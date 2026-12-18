"""仅使用 Python 标准库。网关地址和环境变量名由控制台在导出时写入。"""
import json
import os
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

URL = "__GATEWAY__"
ENV = "__ENVIRONMENT__"


class NoRedirect(HTTPRedirectHandler):
    # 不将本 Agent 的凭据转交给重定向目标。
    def redirect_request(self, *args):
        return None


def main():
    endpoint = urlsplit(URL)
    if endpoint.scheme != "https" and not (
        endpoint.scheme == "http" and endpoint.hostname in ("localhost", "127.0.0.1")
    ):
        sys.exit("远程网关必须使用 HTTPS")
    token = os.environ.get(ENV)
    if not token:
        sys.exit("请在运行环境中配置 " + ENV)
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
               "Authorization": "Bearer " + token}
    client = build_opener(NoRedirect)

    def rpc(method, params, serial=None):
        packet = dict(jsonrpc="2.0", method=method, params=params)
        if serial is not None:
            packet["id"] = serial
        req = Request(URL, json.dumps(packet).encode(), headers)
        with client.open(req, timeout=60) as res:
            if res.headers.get("Mcp-Session-Id"):
                headers["Mcp-Session-Id"] = res.headers["Mcp-Session-Id"]
            if serial is None:
                return
            # 兼容单次 JSON 响应与 SSE 通知，仅读取属于本次请求的结果。
            if res.headers.get_content_type() == "text/event-stream":
                event = []
                for line in res:
                    if line.startswith(b"data:"):
                        event.append(line[5:].strip())
                    elif not line.strip() and event:
                        msg = json.loads(b"\n".join(event))
                        event.clear()
                        if msg.get("id") == serial:
                            break
                else:
                    sys.exit("响应流中断，请先核实执行状态")
            else:
                msg = json.load(res)
            if msg.get("id") != serial or "result" not in msg:
                sys.exit("MCP 请求失败，请核对权限与工具参数")
            return msg["result"]

    # 参数经标准输入传递，避免查询条件进入命令行历史。无参数时列出可用工具。
    if len(sys.argv) > 2:
        sys.exit("用法：python relay.py [完整工具名]，参数 JSON 由 stdin 提供")
    args = json.loads(sys.stdin.buffer.read() or b"{}") if len(sys.argv) == 2 else {}
    if not isinstance(args, dict):
        sys.exit("工具参数必须为 JSON 对象")
    init = rpc("initialize", dict(protocolVersion="2025-06-18", capabilities={},
                                  clientInfo=dict(name="relayhub-skill", version="1.0.0")), 1)
    headers["MCP-Protocol-Version"] = init["protocolVersion"]
    rpc("notifications/initialized", {})
    if len(sys.argv) == 1:
        names, params = [], {}
        while True:
            page = rpc("tools/list", params, 2)
            names.extend(t["name"] for t in page["tools"])
            if not page.get("nextCursor"):
                break
            params = {"cursor": page["nextCursor"]}
        print(json.dumps(names))
    else:
        result = rpc("tools/call", dict(name=sys.argv[1], arguments=args), 3)
        sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode() + b"\n")
        if result.get("isError"):
            sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except HTTPError as exc:
        sys.exit("网关 HTTP " + str(exc.code))
    except (URLError, OSError, ValueError, KeyError):
        sys.exit("请检查 JSON、网络与网关响应。写操作结果未知时请先核实，勿重复提交。")
