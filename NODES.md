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

## 第二步，在节点配置只读连接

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

每个节点可配置 1 至 48 个连接。`alias` 用小写字母开头，同一节点内不可重复。指定 IP 并启用 TLS 时，还需填写与证书匹配的 `tlsName`。每个连接只勾选确实需要的工具。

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

**哪些数据会离开内网？** 连接口令和私钥只由本机读取。节点会上传连接别名、显示名、类型、配置摘要、工具名与结果。查询结果会经过网关并返回给获授权的 Agent，名称和返回值都需要按实际敏感度管理。节点仅支持上表列出的只读工具及连通性检查，不执行任意脚本、命令或原始 SQL。

空闲约每 3 秒轮询一次，超过 45 秒没有心跳视为离线。每个工作区最多同时等待 12 个任务，22 秒内没有收到结果会超时。单次结果最多 700000 字节。任务保存在网关进程内，重启或断线后不会自动重放已下发任务。请运行单个网关应用实例。
