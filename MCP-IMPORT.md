# RelayHub MCP 导入规范

上传项目时，服务在服务器内通过标准 MCP stdio 通信。已有公网服务可通过 Streamable HTTP 接入。Agent 连接自己的网关，例如 `https://relay.example.com/mcp`，使用单独签发的令牌。

## 01 选择接入方式

- **上传 ZIP** 适合纯计算、格式转换等不依赖外网的服务。项目需要能直接用 `node` 或 `python3` 启动，并通过标准输入输出收发 MCP 消息。普通函数、命令行工具和 REST 接口需要先封装为 MCP 服务。
- **远程接入** 适合需要联网、常驻进程或持久化存储的服务。填写已有的 MCP HTTPS 端点，具体限制见第 06 节。
- 不需要 RelayHub 专用 SDK 或 `manifest.json`。在控制台填写名称、标识、版本、描述，以及运行时和入口或远程地址。网关自动发现工具。

## 02 从样例开始

- **Python 文本统计** 用 [count.zip](samples/count.zip) 直接试跑。选 Python，入口填 `main.py`，标识填 `count`。授权后调用 `count__count`，参数为 `{"text":"你好 MCP"}`。预期有 6 个字符、5 个非空白字符、1 行。
- **Node.js 世界时钟** 用 [time.zip](samples/time.zip) 直接试跑。选 Node.js，入口填 `index.js`，标识填 `time`。授权后调用 `time__now`，参数为 `{"timezone":"Asia/Shanghai"}`。预期返回当地时间和 UTC 时间。
- 如果标识或显示名称已存在，请使用新名称和标识。工具前缀随标识变化。仅上传自己审查过的代码。

## 03 打包与依赖

项目目录中的文件直接放在 ZIP 根目录。入口可以放在子目录，依赖清单必须在根目录。Windows PowerShell 在项目目录执行下列命令之一，按需补上自己用到的其他源码和静态资源。

```powershell
# Node.js 示例
Compress-Archive -LiteralPath index.js,package.json,package-lock.json -DestinationPath time.zip

# Python 标准库示例
Compress-Archive -LiteralPath main.py -DestinationPath count.zip
```

- **Node.js 24** 支持 `.js`、`.mjs`、`.cjs`。TypeScript 请先编译，入口指向编译后的文件。有生产依赖时提供 `package.json` 和 `package-lock.json`。锁文件为 v3，依赖使用 `https://registry.npmjs.org/` 且带 SHA-512 完整性摘要。当前不支持 workspaces。安装执行 `npm ci --omit=dev --ignore-scripts`，请勿依赖安装脚本或开发依赖。
- **Python 3.13** 支持 `.py`。只用标准库可省略依赖清单。使用第三方包时提供 `requirements.txt`，每行按 `包名==版本 --hash=sha256:64位十六进制摘要` 填写。所有传递依赖都要固定版本和哈希。只安装兼容 Linux x86_64 的 wheel。
- **入口路径** 从压缩包根目录写起，如 `dist/index.js`。控制台上限 160 个字符。首字符为英文字母、数字或下划线。其余可用上述字符及点、短横线和正斜线。不能含 `..`、绝对路径或启动参数。
- **体积** ZIP 最大 20 MiB，最多 1,200 个条目，单文件解压后不超过 24,000,000 字节，解压总量不超过 100,000,000 字节。路径最长 240 个字符。
- **排除项** 不要带密钥、虚拟环境、`.env*`、`.npmrc`、`.git`、`node_modules` 或 `.deps`。不接受加密条目、符号链接、重复路径、绝对路径、反斜线、冒号、单独的点或双点路径段，以及嵌套的 zip、tar、tgz、gz、rar、7z 文件。

## 04 工具协议与命名

- **stdio** 使用 UTF-8，每行一条 JSON-RPC 消息。标准输出只写协议消息，普通日志写到标准错误。及时刷新输出。建议使用 MCP SDK 处理协议版本协商，兼容旧版时应正确响应初始化流程。
- **发现** 必须支持 `tools/list` 并返回 1 至 100 个工具，最多 16 页。工具名在服务内唯一，仅含英文字母、数字、下划线、短横线或点。单个工具定义序列化后不超过 32,000 个字符，网关保存的工具定义列表合计不超过 262,144 个字符。
- **标识** 使用 1 至 24 个小写英文字母或数字，可用单个短横线分隔。不能以短横线开头或结尾，`hub` 为保留字。名称和标识都应唯一。创建后标识和接入方式固定。
- **路由** 网关向 Agent 暴露 `标识__原工具名`。完整名称最长 64 个字符。服务自身返回原工具名即可。控制台名称最长 64 个字符，描述最长 160 个字符，版本最长 24 个字符，建议使用 `1.0.0`。
- **输入** 每个工具声明对象类型的 JSON Schema。网关用 Ajv 校验参数。建议声明属性、必填项和长度约束。以下是工具定义示例。

```json
{
  "name": "count",
  "description": "统计文本字符数",
  "inputSchema": {
    "type": "object",
    "properties": { "text": { "type": "string", "maxLength": 65536 } },
    "required": ["text"],
    "additionalProperties": false
  }
}
```

- **调用** 支持 `tools/call`，结果需包含 `content` 数组，可附带 `structuredContent`。业务错误可用 `isError: true` 返回。网关仅转发单轮工具调用，不支持要求客户端继续交互的上游请求。下面是结果体示例。

```json
{ "content": [{ "type": "text", "text": "6" }] }
```

## 05 运行边界

- 上传的服务按调用启动。依赖安装阶段可下载依赖，运行阶段默认禁用网络。项目目录只读，可临时写入 `/tmp`，空间 40 MiB。不要依赖本机路径、宿主机密钥或跨调用的进程内状态。
- 在上传窗口添加运行环境变量，例如 `APP_KEY`。只允许大写业务变量名。变量在读取工具清单和调用时注入，依赖安装阶段无法读取。更换 ZIP 或入口时请重填或移除变量。仅向可信服务提供凭据。
- 本机部署的每个运行容器限制为 160 MiB 内存、0.55 CPU 和 48 个进程。最多并行运行两个容器，同一时刻只安装一个项目的依赖。
- 上游连接超时 14 秒，工具调用超时 26 秒，连接、重新发现和执行合计有 32 秒总时限。建议使单次响应明显小于 2 MiB。需要长时间运行时请拆分工具任务。

### 允许指定 HTTPS 请求

在「上传 MCP」填写允许访问的 HTTPS 域名，每行一个，最多 8 个。例如 `api.example.com` 仅匹配该域名，不含子域名。留空时不提供套接字。改变域名后需重新填写运行凭据并核对授权。该策略仅适用于运行期，安装依赖仍需联网。

容器仍使用 [Docker 的 none 网络](https://docs.docker.com/engine/network/drivers/none/)。程序需主动连接 `RELAYHUB_HTTPS_SOCKET` 指向的 Unix 套接字，普通 `fetch` 或 `requests` 不会自动转发。每次连接写入一行 UTF-8 JSON，读取一行响应。下面的 Python 代码可放在工具处理函数中。

```python
import json
import os
import socket

def fetch_summary():
    request = {"url": "https://api.example.com/summary", "method": "GET"}
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(12)
        client.connect(os.environ["RELAYHUB_HTTPS_SOCKET"])
        client.sendall((json.dumps(request) + "\n").encode())
        with client.makefile("r", encoding="utf-8") as response:
            result = json.loads(response.readline())
    if result.get("status") != 200:
        raise RuntimeError("查询未成功")
    return result["body"]
```

只允许公网 IPv4、HTTPS 443 和精确域名。网关不跟随重定向。`method` 可用 GET、POST、PUT、PATCH 或 DELETE，`headers` 支持 Accept、Authorization、Content-Type、X-API-Key 和 User-Agent。`body` 为字符串。响应含 `status` 和 UTF-8 文本 `body`，拒绝或连接失败时返回 `error`。每次运行最多 16 条连接、同时 3 条，每个上游请求限 10 秒，响应体限 1 MiB。受信任域名仍能收到程序主动发送的参数和密钥，请先审查程序。

## 06 远程接入

- 提供 Streamable HTTP 端点，如 `https://mcp.example.com/mcp`。服务域名必须解析到公网 IPv4，使用 HTTPS 默认端口 443。直接填写最终地址。
- 不支持裸 IP、内网、跳转、旧版独立 SSE 地址、查询参数、片段、URL 内账号密码或交互式登录。Agent 的 RelayHub 令牌不会转交给上游。
- 可配置 Bearer 令牌或以 `X-` 开头的请求头，例如 `X-API-Key`。值使用可打印 ASCII 字符，Bearer 只填令牌。更换地址时需重新填写或移除凭据。

## 07 验收与更新

- 在「MCP 服务」选择「上传 MCP」或「接入远程」，核对入口与标识后提交。上传时会安装依赖、连接 MCP 并读取工具列表。确认服务详情中出现预期工具。
- 在「Agent 接入」中授权该服务。打开服务详情选择已授权的 Agent，传入示例参数，执行测试并查看调用日志。测试会实际执行工具。
- 更新服务包、入口、远程地址、运行凭据或工具定义后需要重新授权。调用时发现工具定义和已审核版本不一致，服务会标记异常。重新检查版本和工具定义后再启用。
- **入口不存在** 请检查是否多压了一层文件夹、路径大小写是否一致，编译产物是否包含在 ZIP 内。
- **依赖安装失败** 检查根目录的清单、锁文件版本、依赖源及哈希。使用原生模块时确认不依赖安装脚本或源码编译。
- **无法连接或发现工具** 检查进程能否直接启动、stdout 是否混入日志、是否存在外网依赖、工具名是否超长，或服务是否只启动了 HTTP 监听。
- **Agent 看不到工具** 先检查服务是否启用、对应 Agent 是否已授权，再让 Agent 刷新工具列表。

参考 [MCP 传输规范](https://modelcontextprotocol.io/specification/latest/basic/transports) 和 [MCP 工具规范](https://modelcontextprotocol.io/specification/latest/server/tools)。压缩包、资源限额、路由前缀和授权规则由本版 RelayHub 定义。
