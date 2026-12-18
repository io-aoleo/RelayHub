"""Privileged host adapter. Only accepts fixed build/run profiles via a private Unix socket."""
import json
import os
import re
import socketserver
import subprocess
import threading
import uuid
import tempfile
import stat

ROOT = '/opt/relayhub'
SOCK = ROOT + '/ipc/runner.sock'
NODE = 'relayhub-node:24.24.0'
PY = 'relayhub-python:24.24.0'
slots = threading.BoundedSemaphore(2)
builds = threading.BoundedSemaphore(1)

def command(obj, name):
    job = obj['job']
    if job not in ('run', 'node-install', 'py-install'):
        raise ValueError()
    if not re.fullmatch('[a-f0-9]{32}', obj['id']):
        raise ValueError()
    path = ROOT + '/store/' + obj['id'] + '/src'
    if os.path.realpath(path) != path or not os.path.isdir(path):
        raise ValueError()
    args = ['docker','run','--rm','--name',name,'--label','relayhub.managed=1',
            '--user','10001:10001','--read-only','--cap-drop=ALL',
            '--security-opt=no-new-privileges:true','--pids-limit','48',
            '--memory','160m','--memory-swap','256m','--cpus','0.55',
            '--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=40m,mode=1777',
            '--log-driver','none','-w','/app','-e','HOME=/tmp',
            '-e','NODE_OPTIONS=--max-old-space-size=88','-e','PYTHONDONTWRITEBYTECODE=1']
    if job == 'run':
        # 只挂载本次制品对应的受控 HTTPS 套接字，禁止挂载任意路径或放开容器网络。
        if 'relay' in obj:
            if not re.fullmatch('[a-f0-9]{24}', obj['relay']):
                raise ValueError()
            relay = ROOT + '/store/' + obj['id'] + '/net-' + obj['relay']
            if os.path.realpath(relay) != relay or not stat.S_ISSOCK(os.lstat(relay).st_mode):
                raise ValueError()
            args += ['-v', relay + ':/relayhub.sock:ro', '-e', 'RELAYHUB_HTTPS_SOCKET=/relayhub.sock']
        entry = obj['entry']
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9._/-]{0,180}\.(?:[cm]?js|py)',entry) or '..' in entry:
            raise ValueError()
        return args+['-i','--network','none','-v',path+':/app:ro','-e','PYTHONPATH=/app/.deps',
                     PY if entry.endswith('.py') else NODE,'python3' if entry.endswith('.py') else 'node','/app/'+entry]
    args += ['--network','bridge','-v',path+':/app:rw',NODE if job=='node-install' else PY]
    if job == 'node-install':
        return args+['npm','ci','--ignore-scripts','--omit=dev','--no-fund','--no-audit','--fetch-retries=1']
    return args+['python3','-m','pip','install','--disable-pip-version-check','--no-cache-dir','--require-hashes','--only-binary=:all:','--target=/app/.deps','-r','requirements.txt']

def env_file(values):
    # 只将业务配置交给运行容器。使用匿名内存文件，避免凭据出现在命令行及磁盘临时文件里。
    if not isinstance(values, dict) or len(values) > 12:
        raise ValueError()
    rows = []
    for key, value in values.items():
        if (not re.fullmatch(r'[A-Z][A-Z0-9_]{0,63}', key)
                or re.match(r'PATH$|HOME$|SHELL$|ENV$|IFS$|BASH|LD_|NODE|PYTHON|DOCKER|RELAYHUB|GLIBC|GCONV|LC_|LANG$|TZ$|TMP|MALLOC', key)
                or not isinstance(value, str) or not 1 <= len(value) <= 2048
                or re.search(r'[\x00-\x1f\x7f]', value)):
            raise ValueError()
        rows.append(key + '=' + value + '\n')
    data = ''.join(rows).encode()
    # 兼容尚未提供 os.memfd_create 的 Python 3 版本。/dev/shm 在 Linux 上是 tmpfs。
    stream = tempfile.TemporaryFile(dir='/dev/shm')
    try:
        stream.write(data)
        stream.seek(0)
        return stream
    except Exception:
        stream.close()
        raise

class Handler(socketserver.StreamRequestHandler):
    rbufsize = 0
    def handle(self):
        self.connection.settimeout(4)
        proc = None
        name = 'relayhub-job-' + uuid.uuid4().hex
        limit = None
        try:
            obj = json.loads(self.rfile.readline(32768).decode())
            args = command(obj, name)
            run = obj['job']=='run'
            self.connection.settimeout(None)
            limit = slots if run else builds
            if not limit.acquire(False):
                limit = None
                self.wfile.write(b'BUSY\n')
                return
            stream = env_file(obj['env']) if run and obj.get('env') else None
            try:
                fd = stream.fileno() if stream else None
                if fd is not None:
                    args[2:2] = ['--env-file', '/proc/self/fd/' + str(fd)]
                proc = subprocess.Popen(args, stdin=self.connection if run else subprocess.DEVNULL,
                            stdout=self.connection if run else subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,close_fds=True,
                            pass_fds=(fd,) if fd is not None else ())
            finally:
                if stream is not None:
                    stream.close()
            code = proc.wait(timeout=42 if run else 180)
            if not run:
                self.wfile.write(b'OK\n' if code == 0 else b'FAILED\n')
        except Exception:
            pass
        finally:
            if proc is not None and proc.poll() is None:
                subprocess.call(['docker','rm','-f',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10)
                proc.kill()
                proc.wait()
            if limit is not None:
                limit.release()

class Server(socketserver.ThreadingMixIn,socketserver.UnixStreamServer):
    daemon_threads=True
if __name__=='__main__':
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    srv=Server(SOCK,Handler)
    os.chown(SOCK,10001,10001)
    os.chmod(SOCK,0o600)
    srv.serve_forever()
