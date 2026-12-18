"""Read one new Alibaba-provided CSV on stdin over SSH. Store only in the service secret mount."""
import csv,io,json,os,re,sys,tempfile
base='/opt/relayhub/secure/aliyun-dns'
def install():
    if os.geteuid()!=0 or not os.path.isdir(base):
        raise RuntimeError()
    raw=sys.stdin.buffer.read(4097)
    if len(raw)>4096: raise RuntimeError()
    rows=list(csv.DictReader(io.StringIO(raw.decode("utf-8-sig"))))
    if len(rows)!=1: raise RuntimeError()
    ident=rows[0]["AccessKey ID"].strip()
    secret=rows[0]["AccessKey Secret"].strip()
    if not re.fullmatch(r"LTAI[A-Za-z0-9]{8,60}",ident) or not re.fullmatch(r"[\x21-\x7e]{16,128}",secret):
        raise RuntimeError()
    fd,tmp=tempfile.mkstemp(dir=base)
    try:
        with os.fdopen(fd,'w') as out:
            json.dump(dict(id=ident,secret=secret),out)
            out.flush()
            os.fsync(out.fileno())
            os.fchown(out.fileno(),0,10001)
            os.fchmod(out.fileno(),0o440)
        os.link(tmp,base+'/credentials.json')
    finally:
        os.unlink(tmp)
    print("Installed first credential, ID ending "+ident[-4:])
try:
    install()
except Exception:
    sys.exit("No key installed. Check input CSV format, file ownership and existing configuration.")
