"""Privileged host adapter. Only accepts fixed build/run profiles via a private Unix socket."""
import json
import os
import re
import socketserver
import subprocess
import threading
import uuid
import signal

ROOT = '/opt/relayhub'
SOCK = ROOT + '/ipc/runner.sock'
NODE = 'relayhub-node:24.24.0'
PY = 'relayhub-python:24.24.0'
slots = threading.BoundedSemaphore(2)
builds = threading.BoundedSemaphore(1)

def command(obj, name):
    job = obj['job']
    assert job in ('run', 'node-install', 'py-install')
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
        entry = obj['entry']
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9._/-]{0,180}\.(?:[cm]?js|py)',entry) or '..' in entry:
            raise ValueError()
        return args+['-i','--network','none','-v',path+':/app:ro','-e','PYTHONPATH=/app/.deps',
                     PY if entry.endswith('.py') else NODE,'python3' if entry.endswith('.py') else 'node','/app/'+entry]
    args += ['--network','bridge','-v',path+':/app:rw',NODE if job=='node-install' else PY]
    if job == 'node-install':
        return args+['npm','ci','--ignore-scripts','--omit=dev','--no-fund','--no-audit','--fetch-retries=1']
    return args+['python3','-m','pip','install','--disable-pip-version-check','--no-cache-dir','--require-hashes','--only-binary=:all:','--target=/app/.deps','-r','requirements.txt']

class Handler(socketserver.StreamRequestHandler):
    rbufsize = 0
    def handle(self):
        self.connection.settimeout(4)
        proc = None
        name = 'relayhub-job-' + uuid.uuid4().hex
        limit = None
        try:
            obj = json.loads(self.rfile.readline(1024).decode())
            args = command(obj, name)
            run = obj['job']=='run'
            self.connection.settimeout(None)
            limit = slots if run else builds
            if not limit.acquire(False):
                limit = None
                self.wfile.write(b'BUSY\n')
                return
            proc = subprocess.Popen(args, stdin=self.connection if run else subprocess.DEVNULL,
                        stdout=self.connection if run else subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,close_fds=True)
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
