# 把内网连接交给 RelayHub

假设 MySQL 只能从办公室访问。在能连到它的电脑上运行一个节点，节点主动向 RelayHub 取任务。你可以把不同网络里的节点接到同一个工作区，每个节点单独发令牌。无需将数据库端口暴露到公网。

## 第一步，准备内网机器

使用专用低权限账号，安装 Git 和 Node.js 24，检出与网关相同的版本。机器需要能访问网关的 HTTPS 地址及允许的内部服务。首次安装依赖还需能访问 npm 仓库。

```sh
git clone https://github.com/io-aoleo/RelayHub.git
cd RelayHub
npm ci --omit=dev --ignore-scripts
```

在自己工作区的「内网节点」点「新增节点」。保存仅显示一次的节点令牌，复制完整网关地址。不同账号的地址可能带有 `/w/工作区ID/`。不要使用 Agent 令牌。

## 第二步，在节点配置连接

在仓库外创建仅运行账号可读的 `/etc/relayhub/node.json`，按实际情况替换下列示例值。为数据库创建只读账号，并限制其可读的库、表和字段。

```json
{
  "gateway": "https://relay.example.com/mcp",
  "connections": [
    {
      "kind": "mysql",
      "tools": ["list_tables", "describe_table"],
      "config": {
        "alias": "office",
        "label": "办公室测试库",
        "host": "db.example.com",
        "port": 3306,
        "username": "reader",
        "password": "请替换为本机只读口令",
        "database": "app",
        "tls": true
      }
    }
  ]
}
```

每个节点可配置 1 至 48 个连接。`alias` 用小写字母开头，同一节点内不可重复。指定 IP 并启用 TLS 时，还需填写与证书匹配的 `tlsName`。每个连接只勾选确实需要的工具。下表列出巡检工具，最后一节介绍可选的 SSH 文件读写。

| kind | 可填入 tools 的名称 | 配置说明 |
| --- | --- | --- |
| mysql | `list_tables`、`describe_table`、`select_rows` | 指定一个数据库，查询工具仅支持受限条件 |
| redis | `ping`、`scan`、`type`、`ttl`、`get` | `database` 为字符串编号，例如 `"0"`。可用 `prefix` 限制键前缀 |
| ssh | `uptime`、`disk`、`memory`、`load` | 提供已核对的 `fingerprint`，形如 `SHA256:…`。密钥登录使用 `auth` 为 `key`，并在 `privateKey` 中填私钥内容，按需提供 `passphrase` |

用密钥管理工具将令牌注入环境变量 `RELAYHUB_NODE_TOKEN`。初次调试可在 Bash 交互输入，避免写进命令历史。

```bash
read -rsp 'Node token ' RELAYHUB_NODE_TOKEN
export RELAYHUB_NODE_TOKEN
node worker.ts /etc/relayhub/node.json
```

## 第三步，发布并授权

1. 刷新「内网节点」，核对在线状态、连接别名和工具清单，为连接填写服务标识，例如 `office-db`，点击「发布服务」。
2. 到「Agent 接入」为指定助手勾选该服务的工具。用「权限预览」核对，再测试 `office-db__list_tables`。
3. 验证后用内网机的服务管理器托管进程。每个节点令牌只运行一个进程。变更目标或工具集时先撤销旧授权，重启节点并重新发布。移除节点前先移除它发布的服务，移除节点会撤销令牌。

**哪些数据会离开内网？** 连接口令和私钥只由本机读取。节点会上传连接别名、显示名、类型、配置摘要、工具名与结果。查询结果会经过网关并返回给获授权的 Agent，名称和返回值都需要按实际敏感度管理。文件名和文本正文也会经过网关。节点只接受本机已登记的工具，不接受任意脚本、命令或原始 SQL。

空闲约每 3 秒轮询一次，超过 45 秒没有心跳视为离线。每个工作区最多同时等待 12 个任务，22 秒内没有收到结果会超时。单次结果最多 700000 字节。任务保存在网关进程内，重启或断线后不会自动重放已下发任务。请运行单个网关应用实例。

## 让助手直接读写文本文件

例如，让助手把每天的巡检结果保存在一台内网机器上。你可以只给它 `file_list`、`file_read` 和 `file_write` 三项权限。授权后的写入立即生效，不经过「待确认」。只想读文件时不要勾选 `file_write`。

1. 在目标 Linux 主机准备 Python 3.8 及以上版本，SSH 登录后应位于该账号的主目录。为专用低权限账号创建空的 `~/relayhub-workspace`，权限设为 `700`。检查它是本人所有的普通目录，不能是符号链接，也不要将业务目录或网站目录挂载到这里。
2. 将仓库中经过核对的 [node-files.py](node-files.py) 安装为该目录内的 `relayhub-files.py`，权限设为 `600`。节点固定运行 `python3 -I -B relayhub-workspace/relayhub-files.py`，用标准输入传递参数，助手不能通过文件工具改写这个程序。使用受限账号时，只允许该固定入口及所需巡检命令。
3. 在节点的 SSH 连接中显式添加所需工具，例如 `"tools": ["memory", "file_list", "file_read", "file_write"]`。重启节点后，在控制台发布服务。变更已有工具清单需重新发布，并在「Agent 接入」重新勾选工具。旧的整组权限不会自动得到写入权。
4. 先在「权限预览」确认目标和工具名。命名空间为 `office` 时，`office__file_list` 的参数为 `{}`。调用 `office__file_write` 新建文件可传下面的参数。

```json
{"file":"巡检记录.md","content":"今天的巡检已完成。"}
```

读取时调用 `office__file_read` 并传 `{"file":"巡检记录.md"}`。替换同名文件前先核对原文，写入时额外传 `"replace":true`。超时或断网后先读文件确认结果。网关不会自动重发已领取的任务。

只支持单层普通 UTF-8 文本，后缀限 `.txt`、`.md`、`.csv` 和 `.json`。文件名主体最多 80 个字符，以中文汉字、英文字母或数字开头，也可使用短横线、下划线或单个点。正文最多 24000 个字符且不超过 32 KiB。目录列表最多返回 200 项。禁止存放凭据。接口不支持删除、子目录、软链接、硬链接或运行文件。
