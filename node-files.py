"""RelayHub 节点的独立文本文件接口。安装在 SSH 登录用户的 relayhub-workspace 目录。"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile

LIMIT = 32768
NAME = re.compile(r'[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff.-]{0,79}\.(txt|md|csv|json)')
RESERVED = re.compile(r'(?i)^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\.')
PRIVATE = re.compile(r'(?i)password|passphrase|credential|secret|private.?key|access.?key|api.?key|bearer\s|(?:auth|session)[_-]?token|token\s*[:=]|authorization\s*:|cookie\s*[:=]')


class Denied(Exception):
    pass


def ensure(ok, reason='invalid'):
    if not ok:
        raise Denied(reason)


def plain(entry):
    # Windows 的目录联接、重解析点和 Unix 软链接均不能充当工作目录或文件。
    return not (stat.S_ISLNK(entry.st_mode) or getattr(entry, 'st_file_attributes', 0) & 0x400)


def enter():
    root = Path.home() / 'relayhub-workspace'
    info = root.lstat()
    ensure(plain(info) and stat.S_ISDIR(info.st_mode))
    if os.name == 'posix':
        ensure(info.st_uid == os.getuid() and not (info.st_mode & 0o022))
    os.chdir(root)
    ensure(os.path.samestat(info, os.stat('.')))


def valid_name(name):
    return (isinstance(name, str) and NAME.fullmatch(name) and '..' not in name
            and not RESERVED.match(name) and not PRIVATE.search(name))


def encode(text):
    ensure(isinstance(text, str) and not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', text))
    data = text.encode('utf-8')
    ensure(len(data) <= LIMIT and len(text) <= 24000, 'limit')
    ensure(not PRIVATE.search(text), 'sensitive')
    return data


def inspect_file(name):
    try:
        info = os.lstat(name)
    except FileNotFoundError:
        return None
    ensure(plain(info) and stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    if os.name == 'posix':
        ensure(info.st_uid == os.getuid())
    ensure(info.st_size <= LIMIT, 'limit')
    return info


def read(name, info):
    ensure(info is not None, 'missing')
    flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    with os.fdopen(os.open(name, flags), 'rb') as stream:
        opened = os.fstat(stream.fileno())
        ensure(os.path.samestat(info, opened) and opened.st_nlink == 1)
        data = stream.read(LIMIT + 1)
    text = data.decode('utf-8')
    encode(text)
    return text


def execute(tool, args):
    ensure(isinstance(args, dict))
    if tool == 'file_list':
        ensure(not args)
        names = []
        for name in os.listdir('.'):
            if not valid_name(name):
                continue
            try:
                if inspect_file(name):
                    names.append(name)
            except Denied:
                continue
            if len(names) > 200:
                break
        return {'files': sorted(names[:200]), 'truncated': len(names) > 200}
    name = args.get('file')
    ensure(valid_name(name))
    info = inspect_file(name)
    if tool == 'file_read':
        ensure(set(args) == {'file'})
        return {'file': name, 'content': read(name, info)}
    ensure(tool == 'file_write' and set(args) <= {'file', 'content', 'replace'})
    replace = args.get('replace', False)
    ensure(isinstance(replace, bool))
    data = encode(args.get('content'))
    if info:
        ensure(replace, 'exists')
        # 覆盖前也要确认原文件为普通文本，禁止覆盖二进制、链接或疑似密钥。
        read(name, info)
    # 先在同一目录写入完整内容。新建时使用排他链接，避免并发创建覆盖其他文件。
    fd, temp = tempfile.mkstemp(dir='.', prefix='.relayhub-')
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if info:
            current = inspect_file(name)
            ensure(current and os.path.samestat(info, current) and info.st_mtime_ns == current.st_mtime_ns, 'changed')
            os.replace(temp, name)
            temp = None
        else:
            os.link(temp, name)
    finally:
        if temp is not None:
            os.unlink(temp)
    return {'file': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'replaced': info is not None}


def main():
    # 固定一行 JSON 消息。文件名和正文始终按数据处理，不拼接到命令行。
    try:
        enter()
        line = sys.stdin.buffer.readline(160001)
        ensure(len(line) <= 160000 and line.endswith(b'\n'))
        msg = json.loads(line.decode('utf-8'))
        ensure(isinstance(msg, dict) and set(msg) == {'tool', 'args'})
        reply = {'result': execute(msg['tool'], msg['args'])}
    except Denied as exc:
        reply = {'error': str(exc)}
    except FileExistsError:
        reply = {'error': 'exists'}
    except (ValueError, OSError, TypeError):
        reply = {'error': 'invalid'}
    print(json.dumps(reply, ensure_ascii=True))


if __name__ == '__main__':
    main()
