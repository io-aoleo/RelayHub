"""RelayHub host backup and explicit, offline restore. Run from the installation as root."""
import argparse
import datetime
import fcntl
import hashlib
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.request
import uuid

ROOT = '/opt/relayhub'
BASE = ROOT + '/backups/automatic'
DB = ['docker', 'exec', '-i', 'relayhub-db-1']
APP = ['docker', 'compose']
pattern = re.compile(r'hub-\d{8}T\d{6}-[a-f0-9]{8}\.tar\.gz')


def sql(statement, database='hub'):
    return subprocess.check_output(DB + ['psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
                                         '-U', 'hub', '-d', database, '-c', statement],
                                   timeout=45).decode().strip()


def checksum(path):
    h = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(262144), b''):
            h.update(block)
    return h.hexdigest()


def verify_dump(path):
    with open(path, 'rb') as stream:
        subprocess.check_call(DB + ['pg_restore', '-l'], stdin=stream,
                              stdout=subprocess.DEVNULL, timeout=120)


def create(keep):
    # pg_dump 先固定数据库快照，再归档不可变制品。连接主密钥和 .env 由运维单独保管。
    name = datetime.datetime.utcnow().strftime('hub-%Y%m%dT%H%M%S-') + uuid.uuid4().hex[:8] + '.tar.gz'
    path = os.path.join(BASE, name)
    with tempfile.TemporaryDirectory(dir=BASE) as tmp:
        dump = os.path.join(tmp, 'hub.dump')
        with open(dump, 'xb') as output:
            subprocess.check_call(DB + ['pg_dump', '-U', 'hub', '-d', 'hub', '-Fc', '-Z0'],
                                  stdout=output, timeout=1800)
        verify_dump(dump)
        with tarfile.open(tmp + '/archive', 'w:gz', compresslevel=1) as archive:
            archive.add(dump, arcname='hub.dump')
            archive.add('store', arcname='store', filter=lambda f: f if f.isdir() or f.isfile() else None)
        with open(tmp + '/checksum', 'x') as output:
            output.write(checksum(tmp + '/archive') + '\n')
        os.rename(tmp + '/archive', path)
        os.rename(tmp + '/checksum', path + '.sha256')
    # 仅清理本工具生成并有校验文件的旧包。发布备份和手工存档不参与轮换。
    names = sorted(n for n in os.listdir(BASE) if pattern.fullmatch(n)
                   and os.path.isfile(os.path.join(BASE, n + '.sha256')) and n != name)
    for n in names[:max(0, len(names) - keep + 1)]:
        os.unlink(os.path.join(BASE, n))
        os.unlink(os.path.join(BASE, n + '.sha256'))
    return name


def unpack(name, directory):
    if not pattern.fullmatch(name):
        raise ValueError('Use the backup file name only')
    path = os.path.join(BASE, name)
    with open(path + '.sha256') as expected:
        if checksum(path) != expected.read().strip():
            raise ValueError('Backup checksum mismatch')
    # 逐项写入空目录，不信任归档里的路径、链接、属主或特殊设备。
    with tarfile.open(path, 'r:gz') as archive:
        for entry in archive:
            parts = entry.name.split('/')
            if (entry.name != 'hub.dump' and parts[0] != 'store') or any(x in ('', '.', '..') for x in parts):
                raise ValueError('Invalid backup path')
            target = os.path.join(directory, *parts)
            if entry.isdir():
                os.makedirs(target, exist_ok=True)
            elif entry.isfile():
                with archive.extractfile(entry) as data, open(target, 'xb') as output:
                    shutil.copyfileobj(data, output)
            else:
                raise ValueError('Invalid backup entry')
            if parts[0] == 'store':
                os.chown(target, 10001, 10001)
                os.chmod(target, 0o755 if entry.isdir() or entry.mode & 0o111 else 0o644)
    if not os.path.isdir(directory + '/store'):
        raise ValueError('Missing store')
    os.chmod(directory + '/store', 0o750)
    verify_dump(directory + '/hub.dump')


def restart():
    subprocess.check_call(APP + ['up', '-d', '--no-deps', '--no-build', 'app'], timeout=120)
    for attempt in range(45):
        try:
            with urllib.request.urlopen('http://127.0.0.1:18493/healthz', timeout=2) as r:
                if r.status == 200:
                    return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError('Restored app failed health check')


def restore(name, apply):
    # 先恢复到临时数据库，校验完成后才允许替换。恢复前必须另行核对密钥、停止外部客户端。
    suffix = uuid.uuid4().hex[:12]
    restored, previous = 'rh_verify_' + suffix, 'rh_before_' + suffix
    with tempfile.TemporaryDirectory(dir=ROOT + '/backups') as stage:
        unpack(name, stage)
        sql('create database ' + restored, 'postgres')
        try:
            with open(stage + '/hub.dump', 'rb') as stream:
                subprocess.check_call(DB + ['pg_restore', '-U', 'hub', '-d', restored, '--no-owner',
                                               '--single-transaction', '--exit-on-error'], stdin=stream, timeout=1800)
            if sql('select count(*) from public.hub where id=1', restored) != '1':
                raise ValueError('Not a RelayHub database')
            if not apply:
                print('Archive and temporary database verified')
                return
            # 旧会话和恢复时已失去上下文的待处理请求不可继续使用。
            schemas = ['public'] + sql('select id from public.workspaces', restored).splitlines()
            for key in schemas:
                if key != 'public' and not re.fullmatch('[a-f0-9]{32}', key):
                    raise ValueError('Unexpected workspace')
                schema = 'public' if key == 'public' else 'rh_' + key
                sql("delete from {0}.admin_sessions; update {0}.op_requests set status='expired',payload=null where status in ('pending','running'); update {0}.service_checks set minutes=0".format(schema), restored)
            sql("update public.backup_plan set enabled=false,requested=false,running=false", restored)
            if subprocess.check_output(['docker', 'ps', '-q', '--filter', 'label=relayhub.managed=1']).strip():
                raise RuntimeError('Wait for running jobs to finish')
            old_store = ROOT + '/backups/' + previous
            subprocess.check_call(APP + ['stop', 'app'], timeout=90)
            moved = switched = False
            try:
                sql('alter database hub rename to ' + previous, 'postgres')
                moved = True
                sql('alter database ' + restored + ' rename to hub', 'postgres')
                switched = True
                os.rename('store', old_store)
                os.rename(stage + '/store', 'store')
                restart()
            except BaseException:
                subprocess.check_call(APP + ['stop', 'app'], timeout=90)
                if os.path.isdir(old_store):
                    if os.path.isdir('store'):
                        os.rename('store', stage + '/failed-store')
                    os.rename(old_store, 'store')
                if switched:
                    sql('alter database hub rename to ' + restored, 'postgres')
                if moved:
                    sql('alter database ' + previous + ' rename to hub', 'postgres')
                restart()
                raise
            print('Previous database and store retained:', previous)
        finally:
            sql('drop database if exists ' + restored, 'postgres')


def main():
    p = argparse.ArgumentParser()
    p.add_argument('action', choices=['scheduled', 'create', 'verify', 'restore'])
    p.add_argument('name', nargs='?')
    p.add_argument('--confirm-replace-all-workspaces', action='store_true')
    args = p.parse_args()
    if os.geteuid() != 0:
        p.error('Run on the host as root')
    os.chdir(ROOT)
    os.umask(0o077)
    os.makedirs(BASE, mode=0o700, exist_ok=True)
    with open(BASE + '/.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action in ('verify', 'restore'):
            if not args.name or (args.action == 'restore' and not args.confirm_replace_all_workspaces):
                p.error('A file name is required. To replace all workspaces add --confirm-replace-all-workspaces')
            return restore(args.name, args.action == 'restore')
        condition = "true" if args.action == 'create' else """requested or (enabled and
         extract(hour from now() at time zone 'UTC')>=hour and
         (attempt is null or (attempt at time zone 'UTC')::date<(now() at time zone 'UTC')::date))"""
        keep = sql("update public.backup_plan set running=true,requested=false,attempt=now() where " + condition + " returning keep")
        if not keep:
            return
        try:
            name = create(int(keep))
            sql("update public.backup_plan set running=false,success=true,filename='" + name + "'")
            print(name)
        except BaseException:
            sql('update public.backup_plan set running=false,success=false')
            raise


if __name__ == '__main__':
    main()
