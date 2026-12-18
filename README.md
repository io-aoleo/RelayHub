# RelayHub

[English](README.en.md) · [MCP 导入规范](MCP-IMPORT.md) · [阿里云 DNS](ALIDNS.md) · [Apache-2.0](LICENSE)

用一个 `/mcp` 地址连接多个 MCP 服务，为每个 Agent 单独分配环境、工具和 Skill。适合需要集中管理开发环境、数据库与运维工具的个人或小团队。控制台采用中文界面，当前支持一个管理员。

例如，给开发助手开放测试库的表结构查询和两台主机的内存巡检，把生产库排除在授权范围外。需要修改数据时，可以单独开放指定环境的写入工具，逐笔核对和批准请求。

| 能力 | 使用方式 |
| --- | --- |
| 托管与聚合 | 上传 Node.js 或 Python ZIP，按调用启动隔离容器。也可接入公开的 HTTPS MCP |
| 工具发现 | 直接列出所有获准工具，或按需查询服务目录、工具参数和使用指南 |
| 权限与审批 | 按 Agent、环境、工具授权。内置数据库写入和指定运维操作进入审批队列 |
| Skill | 管理可读取的 Markdown 正文，或为某个 Agent 导出带 Python 客户端的调用包 |

## 在 Linux 上安装

准备一台专用 Linux x86_64 主机，需有 systemd、Docker Engine、Compose v2、Python 3、Bash、curl、tar 和 OpenSSL。把发布目录放到 `/opt/relayhub`。以下命令在服务器上以 root 执行。安装脚本会构建运行镜像、安装具有 Docker 权限的系统服务，并启动 PostgreSQL 和应用。请先检查脚本和主机权限。仓库内已附带编译好的控制台。

```sh
cd /opt/relayhub
bash install.sh
docker compose ps
curl -fsS http://127.0.0.1:18493/healthz
```

首次安装自动生成受限权限的 `.env` 与连接加密密钥。可对照 [.env.example](.env.example) 编辑配置，保留原有 DB_SECRET。切勿把模板直接覆盖到已部署的环境。修改配置后执行 `docker compose up -d app`。

## 初始化管理员

默认监听回环地址。在装有 Node.js 24 和项目源码的可信电脑上，先核对 SSH 主机指纹，将下方的 `my-server` 替换为有权在安装目录运行 Docker Compose 的 SSH 主机别名。保持第一个终端运行。

```sh
ssh -N -L 18493:127.0.0.1:18493 my-server
```

在第二个终端的项目根目录执行以下命令。生成的私密 HTML 留在本机，传给服务器的是一次性设置凭据的摘要。

```sh
node create-setup.mjs RelayHub-Setup.html | ssh -T my-server "cd /opt/relayhub && docker compose exec -T app node init-admin.mjs"
```

打开本机 `RelayHub-Setup.html`，确认目标为 `http://127.0.0.1:18493`，点击开始设置后在 10 分钟内完成。文件最长有效 7 天，用完请删除。此命令无法覆盖已有管理员。当前没有在线找回密码功能。

公网部署需先配置 TLS 反向代理。在服务器的 `.env` 设置自己的 `PUBLIC_URL=https://relay.example.com` 并更新应用。本机运行初始化命令前也要设置相同的 PUBLIC_URL 环境变量。可用 `bash https.sh relay.example.com > site.conf` 生成示例，按实际环境修改证书和站点路径。脚本不会申请证书或更改运行中的代理。示例假设代理能访问宿主机回环地址。

## 数据和维护

- PostgreSQL 使用 `relayhub_database` 卷，上传制品位于 `/opt/relayhub/store`。更新前备份数据库、制品、配置和单独加密保存的连接密钥，验证能恢复。不要执行 `docker compose down -v`。
- `CALL_LOG_RETENTION_DAYS` 和 `REQUEST_RETENTION_DAYS` 分别控制调用日志与审批历史，默认 30 天，允许 1 至 3650 的整数。清理分别每小时、每分钟执行。调低期限会删除超期记录，已有备份单独管理。管理审计没有自动清理策略。
- 使用 `docker compose logs --tail=60 app` 和 `systemctl status relayhub-runner` 排查问题。开发构建使用 Node.js 24，执行 `npm ci`、`npm test` 完成类型检查与构建。
- 仅允许可信管理员上传服务。托管运行器在宿主机拥有 Docker 权限，安装依赖时需要联网。不要把它作为公开的匿名代码执行服务。内置 DNS 使用二次确认，与数据库的人工审批机制不同。

## 第一次调用

1. 进入“Agent 接入”，新增 Agent，展开所需服务，为每个环境勾选工具，也可单独勾选 Skill。「权限预览」会显示实际清单。打开“接入配置”，签发 90 天独立令牌并安全保存。服务端只保存摘要，重新签发会立即撤销原令牌。
2. 按客户端复制配置，Codex 需把令牌放入示例中指定的环境变量，VS Code 会在连接时提示输入。公网入口启用后确认 URL 为 https://relay.example.com/mcp 。不要在明文公网连接中发送令牌。
3. 客户端重新列出工具，先调用 hub__list_mcps 查看已授权服务。使用 hub__list_skills 查找授权技能，再调用 hub__read_skill 读取已授权的技能标识。技能正文不授予额外权限，也不会自动安装到本地。
4. 服务详情的测试按钮会执行真实操作。检查调用日志中的 Agent、工具、耗时及结果。权限按服务、环境和工具授予，换包、改服务入口、变更工具定义或技能正文后要重新授权。

## 查看 Agent 活动与导出 Skill

「Agent 接入」在页面可见且未打开弹窗时每 15 秒刷新。最近访问表示通过令牌鉴权的请求，包括握手和工具发现。最近调用显示最后写入日志的外部工具请求，悬停可查看具体时间。需要审批的工具返回成功只表示请求已受理，执行结果请看「待确认」。管理台试调和升级前缺少 Agent ID 的日志不参与统计。

1. 在目标 Agent 行点击「导出 Skill」。解压 ZIP，将包含 `SKILL.md` 和 `scripts/relay.py` 的完整目录放入客户端的技能目录，例如 Codex 的 `~/.agents/skills/`。
2. 已配置相应 RelayHub MCP 的客户端可直接调用。其他客户端需要 Python 3，并在执行环境中设置「接入配置」显示的令牌环境变量。ZIP 只含地址和变量名，不含令牌。远程连接需使用 HTTPS。
3. 重新加载技能后，使用美元符号加目录名指定技能，例如 `$relayhub-demo-0123456789 列出我可用的服务`。可在技能目录运行 `python scripts/relay.py` 验证工具列表。授权变化无需重新导出，令牌轮换后更新环境变量并重启客户端。

超过 3 个环境时，「编辑授权」按环境折叠工具。可搜索环境标识、名称或网络，筛选授权状态。勾选环境后可批量清除授权，MySQL 和 Redis 还可批量设为只读（替换已选环境的工具集）。展开单行可单独配置写权限。更改筛选会取消批量勾选，保留已编辑的权限。点击「保存授权」后生效。

## 内置连接和工具目录

- 在「MCP 服务」打开 SSH、MySQL 或 Redis 并新增连接。同一个服务下可并列配置 dev、test、prod。每个标识由小写字母开头，至多 32 位，支持小写字母、数字、短横线和下划线。环境名称、标识和网络类型会提供给获准的 Agent，不要填写秘密。
- 输入完整的内网 IPv4 地址即可使用内网标记，覆盖 10.0.0.0/8、172.16.0.0/12、192.168.0.0/16。服务器必须能路由到对应内网，如已接入目标 VPC 或 VPN。网络类型只描述地址范围。内网域名请填写固定 IP，在使用 TLS 时另填证书域名。排查时使用「测试连接」，确认路由、端口、TLS、账号与权限。保存操作不自动连通或建立隧道。
- SSH 支持密码、专用私钥及其口令。获取主机指纹后，用可信渠道核对再确认。只读巡检包括 uptime、disk、memory 和 load，适用于 Linux。Agent 无法输入任意命令。MySQL 与 Redis 默认启用 TLS 并校验证书。
- 凭据使用 AES-256-GCM 加密并与连接 ID 绑定。仅在 HTTPS 管理页面输入，修改时留空沿用现有密码或私钥。修改连接目标、认证类型、用户、环境标识或范围时需重新填写认证，并重新授权。停用保留授权，删除时清除相应授权。管理台的网络、启用状态不代表当前连通性。
- 连接加密密钥保存在服务器 `/opt/relayhub/secure/connections/key`，须与数据库分开保护和备份，勿打入发布包。现有部署先备份数据库，再执行 `bash init-connections.sh` 和 `docker compose up -d --build app`。不得在已有加密数据时重新生成密钥。首次启动自动登记内置服务，若命名空间冲突则保留原服务。
- 通过服务详情中的「使用指南」维护面向所有已授权 Agent 的 Markdown。可直接调用 `hub__list_mcps` 和 `hub__get_mcp`，再用 `hub__list_tools` 读取工具参数。目录环境中的 `network` 为 `private`（内网）或 `public`（公网）。Agent 按环境标识传参。新环境默认不授权。
- 直接模式示例为调用 `mysql__list_tables`，参数为 `{"connection":"dev"}`。按需模式调用 `hub__call_tool`，参数为 `{"name":"mysql__list_tables","arguments":{"connection":"dev"}}`。两种模式共用相同权限。修改后刷新客户端工具清单。

## 数据库读写

1. 在「MCP 服务」选择 MySQL 或 Redis，按环境分别新建、测试并保存连接。网关需要能够到达目标 IP 和端口。使用专用数据库账号，按表或键前缀限定它的操作范围。连接测试只检查可连接性。
2. 在「Agent 接入」打开「编辑授权」，每个环境可以选择「仅读取」「全部读写」或逐项勾选。新工具不会自动授予已有 Agent。单独选择写入时，建议同时勾选 `request_status`。保存后在「权限预览」检查实际清单。
3. 查询直接执行。写入先返回 `pending`、申请 ID 和审批链接。管理员在「待确认」核对环境和目标后批准或拒绝，10 分钟有效。Agent 用对应服务的 `request_status` 和同一环境查询进度，仅 `succeeded` 表示执行成功。管理页的工具测试也需要审批。出现超时、连接中断或结果未知时先读回数据，不要自动重试写入。
4. 修改行前重查行和字段信息，修改 Redis 键前重查原值及到期时间。授权失效或检测到数据变化时需要重新申请。审批内容可能含业务数据，管理员能看到当前值和拟写入值，部分敏感字段按名称隐藏。不要操作口令、令牌等秘密。不得传入任意 SQL 或 Redis 命令。

| 服务 | 已授权即可调用 | 需要逐次审批 |
| --- | --- | --- |
| MySQL | `list_tables`、`describe_table`、`select_rows` | `insert_row`、`update_row`、`delete_row` |
| Redis | `ping`、`scan`、`type`、`ttl`、`get` | `set`、`delete`、`expire`、`persist` |

MySQL 查询每次最多 50 行和 16 列。写入限当前库的 InnoDB 基表，每次指定一行。修改和删除须传完整主键（含复合主键各列），禁止改主键。大整数、精确小数请用字符串。账号需要 SELECT 及相应表的写权限，触发器和外键级联仍可能修改其他数据。

Redis 建议限定键前缀，参数 `key` 必须含完整前缀。写操作只接受 16 KiB 以内的 UTF-8 字符串键值。`set` 省略 `ttlSeconds` 时新键永久，已有键保留原到期时间。`expire` 可指定 1 至 31536000 秒，`persist` 移除过期时间。需要允许检查键和使用事务的命令，包括 WATCH、MULTI、EXEC。覆盖时用 KEEPTTL（Redis 6+），已带过期时间的键需要 PEXPIRETIME（Redis 7+）。

直接模式示例

```json
{"name":"mysql__update_row","arguments":{"connection":"dev","table":"orders","where":{"id":42},"values":{"status":"paid"}}}
```

```json
{"name":"redis__set","arguments":{"connection":"test","key":"app:banner","value":"测试","ttlSeconds":600}}
```

```json
{"name":"redis__request_status","arguments":{"connection":"test","requestId":"填写本次申请返回的 ID"}}
```


## 运维审批与小红书

- 巡检与运维使用独立的受限 SSH 密钥。巡检密钥保留原四条命令。运维密钥通过 OpenSSH 强制命令只接受 ops-host.py 定义的操作。禁止请求任意 shell、容器内命令或任意路径。
- 管理页面的「待确认」列出变更。管理员核对后点击「批准并执行」或「拒绝」。每次申请有效 10 分钟，执行前复查授权及目标摘要。失败、超时或中断时，先查看实际状态。Agent 调用 request_status 查询进度。调用日志中的申请成功仅表示成功提交，最终结果以审批记录为准。
- Docker 容器可查看状态和近期日志，日志按规则过滤常见敏感内容，仍需限制读取权限。支持申请启动、停止、重启。服务重启和部署适用于服务器登记的 Compose 项目。部署使用已有配置及本地镜像，禁止拉取或构建。网关、反向代理和连接通道相关容器受保护。文件读写限登录账号家目录下的 relayhub-workspace 单层文本文件。不要在此处保存凭据。
- 从「MCP 服务 → 小红书 → 管理账号」新增账号、扫码登录或检查登录状态。小红书服务会自动操作网页，可能触发平台提醒或限制。暂停服务后网关禁止登录和调用，已有账号配置保留。小红书账号由运维主机上的独立容器提供，来源为 https://github.com/xpzouying/xiaohongshu-mcp ，启用前由主机管理员核验镜像及其认证方式，将完整镜像引用写入受限账号的 `~/.ssh/relayhub-xhs.image`，格式为 `仓库/命名空间/xiaohongshu-mcp@sha256:64位小写十六进制摘要`，再创建 `~/.ssh/relayhub-xhs.enabled`。仅监听运维主机的回环地址。每个账号的登录目录单独保存。请在「小红书账号」选择登录管理、获取二维码，用本人 App 扫码后检查登录。管理员可以直接创建账号，Agent 可调用 xhs__add_account 申请，获批后仍需扫码和单独授权。提供登录状态、个人资料、笔记搜索与推荐列表。请勿向 Agent 发送 Cookie、二维码或验证码。
- 运维受限组件位于各主机的 ~/.ssh/relayhub-ops-v1.py，可部署项目清单位于 ~/.ssh/relayhub-projects.json。小红书组件需单独启用。ops-register.mjs 为受信任的维护命令。新增运维主机需由管理员部署受限组件并绑定独立公钥，普通新增的 SSH 连接只具备基础巡检。移除连接时同步清理对应主机 authorized_keys 中匹配的受限公钥，勿影响其他条目。

## 阿里云 DNS MCP

在「Agent 接入」中授权内置的阿里云 DNS 服务。详见 [域名解析工具与配置](ALIDNS.md)。

## 上传规范

详见 [MCP 导入规范](MCP-IMPORT.md)。可直接上传 [Python 示例](samples/count.zip) 或 [Node.js 示例](samples/time.zip)。

- 仅可信管理员使用。ZIP 限 20 MB，解压总量 100 MB，最多 1,200 项。依赖清单放根目录，选择真实入口，如 index.js 或 main.py。依赖安装成功后系统用 tools/list 注册工具，旧版本在新包验证通过前可继续使用。
- Node.js 24 要求预先编译到 JavaScript。依赖需 package.json 和 npm 官方源的 v3 package-lock.json，禁用安装脚本。Python 使用自带标准库或含完整 SHA256、固定版本的 requirements.txt，仅限 wheel。请勿上传密钥、虚拟环境或 node_modules。
- 服务按调用启动，默认无网络、只读根目录、限制内存和进程。单个调用内完成工具发现和执行。不支持跨请求常驻状态、客户端文件系统、脚本自动执行或上游交互式授权。需要外网时可接入无需鉴权的公开 HTTPS MCP，限公共 IPv4、443 端口、无重定向。
- Skill 支持 SKILL.md 或包含该文件的 ZIP，浏览器仅提交展示字段和正文。附带脚本和资源不分发。
- 版本历史可回滚最近 30 个记录。删除会撤销授权和移除当前资源，历史版本与包保留。调用日志默认保留 30 天，管理审计单独保存。监控磁盘；当前没有自动清理旧制品、异机备份或高可用切换。
