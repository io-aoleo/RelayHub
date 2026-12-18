"""RelayHub SSH forced command. Python >=3.6. One bounded JSON request per connection."""
import os, sys, json, re, hashlib, stat, tempfile, subprocess, fcntl, pwd, signal
from pathlib import Path

HOME = Path(pwd.getpwuid(os.getuid()).pw_dir)
ROOT = HOME / 'relayhub-workspace'
CONFIG = HOME / '.ssh' / 'relayhub-projects.json'
DOCKER = '/usr/bin/docker'
NAME = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}')
FILE = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}\.(txt|md|csv|html|css|json)')
PRIVATE = re.compile(r'(?i)(?:secret|password|api[_-]?key|passphrase|passw[d]?|private.?key|access.?key|authorization|credential|cookie|auth.?token|bearer\s|token[=: ]|session.?id|(?:ssh-|BEGIN ).*KEY|[a-z]+://\S+@|[a-z0-9+/=_-]{40,})')
PROTECTED = re.compile(r'(?i)^(?:relayhub(?:[-_]|$)|.*(?:frps|frpc|openresty))')
READ = ('docker_list','docker_logs','project_list','service_list','file_list','file_read')
WRITE = ('docker_control','service_restart','project_deploy','file_write')
class Denied(Exception):
    pass
def check(condition,why='invalid'):
    if not condition:
        raise Denied(why)
def digest(data):
    return hashlib.sha256(data).hexdigest()
def run(args,timeout=6,cwd=None):
    with tempfile.TemporaryFile() as output:
        p=subprocess.Popen([DOCKER]+args,stdin=subprocess.DEVNULL,stdout=output,stderr=subprocess.STDOUT if args[0]=='logs' else subprocess.DEVNULL,
             cwd=str(cwd or HOME),start_new_session=True,env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(HOME),'LANG':'C.UTF-8'})
        try:
            check(p.wait(timeout=timeout)==0,'operation')
        except subprocess.TimeoutExpired:
            try: os.killpg(p.pid,signal.SIGKILL)
            except ProcessLookupError: pass
            p.wait()
            raise Denied('timeout')
        output.seek(0)
        return output.read(131072).decode('utf8','replace')
def inventory():
    rows=[]
    fmt='{{.ID}}\t{{.Names}}\t{{.State}}\t{{.Status}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}'
    for line in run(['ps','-a','--no-trunc','--format',fmt]).splitlines():
        parts=line.split('\t')
        if len(parts)!=6: continue
        ident,name,state,status,project,service=parts
        if not NAME.fullmatch(name) or not re.fullmatch('[0-9a-f]{64}',ident):continue
        rows.append(dict(name=name,id=ident,state=state,status=status[:120],project=project,service=service,
                    protected=bool(PROTECTED.match(name) or PROTECTED.match(project))))
    return rows
def loglines(raw):
    out=[]
    for line in raw.splitlines():
        if PRIVATE.search(line):out.append('[redacted]')
        else:out.append(re.sub(r'[\x00-\x1f\x7f]','',line)[:360])
    return out
def projects():
    check(CONFIG.is_file() and not CONFIG.is_symlink(),'projects')
    conf=json.loads(CONFIG.read_text(encoding='utf8'))
    return {name:Path(p) for name,p in conf.items() if NAME.fullmatch(name) and not PROTECTED.match(name)}
def target_file(name):
    check(FILE.fullmatch(name) and not PRIVATE.search(name),'file')
    check(ROOT.is_dir() and not ROOT.is_symlink() and ROOT.stat().st_uid==os.getuid(),'file')
    path=ROOT/name
    check(not path.is_symlink(),'file')
    if not path.exists():return path,None
    fd=os.open(str(path),os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as stream:
        info=os.fstat(fd)
        check(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_uid==os.getuid() and info.st_size<=32768,'file')
        s=stream.read(32769).decode('utf8')
        check(len(s.encode())<=32768 and not PRIVATE.search(s) and '\0' not in s,'sensitive')
        return path,s
def operate(message):
    name=message['tool']
    args=message['args']
    phase=message['phase']
    check(isinstance(args,dict))
    check((phase=='read' and name in READ) or (phase in ('preview','execute') and name in WRITE))
    if name=='file_list':
        return sorted(p.name for p in ROOT.iterdir() if FILE.fullmatch(p.name) and not PRIVATE.search(p.name) and p.is_file() and not p.is_symlink())[:200]
    if name in ('file_read','file_write'):
        path,old=target_file(args['file'])
        if name=='file_read':
            check(old is not None,'missing')
            return {'file':path.name,'content':old}
        content=args['content']
        check(isinstance(content,str) and len(content.encode())<=32768 and not PRIVATE.search(content) and '\0' not in content,'sensitive')
        check(old!=content,'unchanged')
        plan={'file':path.name,'before':old,'after':content}
        def apply():
            fd,tmp=tempfile.mkstemp(dir=str(ROOT))
            try:
                with os.fdopen(fd,'wb') as out:
                    out.write(content.encode())
                    out.flush()
                    os.fsync(out.fileno())
                check(target_file(path.name)[1]==old,'changed')
                os.replace(tmp,str(path))
            finally:
                if os.path.exists(tmp):os.unlink(tmp)
    elif name.startswith('docker_'):
        rows=inventory()
        if name=='docker_list':
            return [{k:v for k,v in s.items() if k!='id'} for s in rows][:200]
        box=next((s for s in rows if s['name']==args['container']),None)
        check(box is not None,'missing')
        check(not box['protected'],'protected')
        if name=='docker_logs':
            n=args.get('lines',30)
            check(type(n)==int and 1<=n<=100)
            return {'lines':loglines(run(['logs','--tail',str(n),box['id']]))}
        action=args['action']
        check(action in ('stop','start','restart'))
        plan={'container':box['name'],'id':box['id'],'action':action,'state':box['state']}
        def apply():
            run([action,box['id']],25)
    else:
        entries=projects()
        if name=='project_list':
            return sorted(entries)
        rows=inventory()
        if name=='service_list':
            return [{'project':s['project'],'service':s['service'],'container':s['name'],'state':s['state']} for s in rows if s['project'] in entries and s['service'] and not s['protected']][:200]
        project=args['project']
        check(project in entries,'projects')
        path=entries[project]
        check(path.is_absolute() and path.is_file() and not path.is_symlink() and path.stat().st_size<=1048576,'projects')
        selected=[s for s in rows if s['project']==project]
        check(selected and not any(s['protected'] for s in selected),'protected')
        base=['compose','-p',project,'-f',str(path)]
        if name=='service_restart':
            service=args['service']
            check(NAME.fullmatch(service))
            selected=[s for s in selected if s['service']==service]
            check(selected,'missing')
            command=base+['restart','--no-deps',service]
        else:
            command=base+['up','-d','--no-build','--pull','never']
        # Bind approval to the expanded Compose model without sending secrets.
        model=run(base+['config','--format','json'],cwd=path.parent)
        check(isinstance(json.loads(model)['services'],dict))
        plan={'project':project,'containers':sorted(s['name'] for s in selected),'revision':digest(model.encode()),'action':name}
        if name=='service_restart':plan['service']=service
        def apply():
            run(command,30,path.parent)
    revision=digest(json.dumps([name,args,plan],sort_keys=True).encode())
    if phase=='preview':return {'revision':revision,'plan':plan}
    check(message.get('revision')==revision,'changed')
    apply()
    return {'ok':True}
def xhs(message):
    import urllib.request,urllib.parse,secrets,time
    check((HOME/'.ssh'/'relayhub-xhs.enabled').is_file(),'unavailable')
    account=message['account']
    check(re.fullmatch('[a-f0-9]{32}',account))
    action=message['tool']
    routes={'check_login':'login/status','qrcode':'login/qrcode','profile':'user/me','feeds':'feeds/list','search':'feeds/search'}
    check(action in routes or action in ('bootstrap','retire'))
    folder=HOME/'.relayhub-xhs'/account
    container='relayhub-xhs-'+account
    check(not folder.is_symlink() and not folder.parent.is_symlink())
    envfile=folder/'access.env'
    if action=='bootstrap':
        os.umask(0o077)
        folder.mkdir(mode=0o700,parents=True,exist_ok=True)
        (folder/'browser').mkdir(mode=0o700,exist_ok=True)
        if not envfile.exists():
            with envfile.open('x') as out:out.write('AUTH_TOKEN='+secrets.token_hex(32)+'\n')
        existing=run(['ps','-a','--filter','name=^/'+container+'$','--format','{{.Names}}']).strip()
        if not existing:
            # 镜像由受限主机管理员选定并锁定摘要，远端请求不接受镜像名或标签。
            source=HOME/'.ssh'/'relayhub-xhs.image'
            check(source.is_file() and not source.is_symlink(),'unavailable')
            image=source.read_text(encoding='utf8').strip()
            check(re.fullmatch('[a-z0-9][a-z0-9._:/-]*/xiaohongshu-mcp@sha256:[0-9a-f]{64}',image),'unavailable')
            run(['run','--detach','--name',container,'--label','relayhub.xhs='+account,'--restart=unless-stopped',
                 '--memory=1250m','--cpus=1.5','--pids-limit=240','--shm-size=192m','--security-opt=no-new-privileges',
                 '--log-driver=none','--env-file',str(envfile),'-e','COOKIES_PATH=/app/data/cookies.json',
                 '-e','HOME=/app/data/home','-e','XDG_CONFIG_HOME=/app/data/config',
                 '--volume',str(folder/'browser')+':/app/data','--publish','127.0.0.1::18060',image],timeout=22)
        else:
            check(existing==container)
            run(['start',container],timeout=15)
    check(envfile.is_file() and not envfile.is_symlink(),'unavailable')
    marker=run(['inspect','--type=container','--format','{{index .Config.Labels "relayhub.xhs"}}',container]).strip()
    check(marker==account,'unavailable')
    if action=='retire':
        run(['rm','-f',container],timeout=15)
        return {'retired':True}
    port=run(['port',container,'18060/tcp']).strip()
    check(re.fullmatch(r'127\.0\.0\.1:\d{1,5}',port),'unavailable')
    token=envfile.read_text().strip().split('=',1)[1]
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    def get(route):
        req=urllib.request.Request('http://'+port+'/'+route,headers={'Authorization':'Bearer '+token})
        with client.open(req,timeout=33) as r:
            data=json.loads(r.read(3*1024*1024).decode('utf8'))
            check(data.get('success',True),'unavailable')
            return data.get('data',data)
    if action=='bootstrap':
        for attempt in range(15):
            try:
                get('health')
                return {'ready':True}
            except Exception:time.sleep(.4)
        raise Denied('unavailable')
    url='api/v1/'+routes[action]
    if action=='search':
        keyword=message['keyword']
        check(0<len(keyword)<=80)
        url+='?'+urllib.parse.urlencode({'keyword':keyword})
    try:
        data=get(url)
    except Exception:
        raise Denied('unavailable')
    if action=='qrcode':
        image=data.get('img') or data.get('image') or data.get('qrcode') or ''
        if image and not image.startswith('data:'): image='data:image/png;base64,'+image
        check(data.get('is_logged_in') or re.fullmatch(r'data:image/(?:png|jpeg);base64,[A-Za-z0-9+/=]{100,400000}',image),'unavailable')
        return {'loggedIn':bool(data.get('is_logged_in')),'image':image}
    if action=='check_login':
        return {'loggedIn':bool(data.get('is_logged_in'))}
    def safe(obj):
        if isinstance(obj,dict):
            return {k:safe(v) for k,v in obj.items() if re.sub('[^a-z]','',k.lower()) in (
              'id','nickname','userid','user','displaytitle','type','notecard','likedcount','commentcount','title','desc','basicinfo','data','feeds','count','interactinfo','interactions','redid','follows','fans','name','value','text','content','modeltype','userbasicinfo')}
        if isinstance(obj,list):return [safe(v) for v in obj[:24]]
        if isinstance(obj,str):return obj[:500]
        return obj
    return safe(data)


def main():
    check(os.environ.get('SSH_ORIGINAL_COMMAND')=='relayhub-ops-v1')
    msg=sys.stdin.buffer.read(65537)
    check(0<len(msg)<=65536)
    message=json.loads(msg.decode('utf8'))
    if message.get('phase')=='xhs':return xhs(message)
    if message.get('phase')=='execute':
        with open(str(HOME/'.ssh'/'relayhub-ops.lock'),'a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            return operate(message)
    return operate(message)
if __name__=='__main__':
    try:
        result={'result':main()}
    except Denied as exc:
        result={'error':str(exc)}
    except Exception:
        result={'error':'operation'}
    sys.stdout.buffer.write((json.dumps(result,ensure_ascii=False)+'\n').encode('utf8'))
