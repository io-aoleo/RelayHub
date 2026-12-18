# RelayHub 安装与使用手册

[返回首页](README.md) · [MCP 导入规范](MCP-IMPORT.md) · [阿里云 DNS](ALIDNS.md)

## 在 Linux 上安装

准备一台专用 Linux x86_64 主机，需有 systemd、Docker Engine、Compose v2、Python 3、Bash、curl、tar 和 OpenSSL。首次安装可用 Git 下载，或把解压后的仓库内容放到 `/opt/relayhub`。以下命令在服务器上以 root 执行。安装脚本会构建运行镜像、安装具有 Docker 权限的系统服务，并启动 PostgreSQL 和应用。请先检查脚本和主机权限。仓库内已附带编译好的控制台。

```sh
# 仅在首次安装且尚未下载源码时执行下一行
git clone https://github.com/io-aoleo/RelayHub.git /opt/relayhub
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

## 从旧版升级

1. 先按上节备份。保留 `.env`、`store/`、`secure/` 与原有数据库卷。遗失 `secure/connections/key` 会导致已有连接和运行凭据无法解密。
2. 将新版源码和 `dist/` 同步到安装目录，核对 `docker compose config --quiet`，运行 `docker compose build app`。首次启动会在 PostgreSQL 新建检查、授权模板及运行配置表，增加工作区目录、节点、通知和备份计划表，为令牌添加轮换字段，并为调用时间建索引。日志量大时应预留建索引时间。
3. 等正在执行的任务结束后，先运行 `systemctl restart relayhub-runner`，再执行 `docker compose up -d --no-deps app`。运行器必须一起更新才能向托管容器传递变量。更新期间网关短暂不可用。
4. 用 `curl -fsS http://127.0.0.1:18493/healthz` 检查应用和数据库，再到「权限预览」核对现有授权。定时检查初始关闭。
5. 安装计划检查器。它每 5 分钟查看是否有任务，默认不创建定时备份。

```sh
install -m 644 relayhub-backup.service relayhub-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now relayhub-backup.timer
```

## 工作区与备份

原管理员在「系统设置 → 用户与工作区」创建或停用账号。新用户登录后有自己的服务、版本、连接、运行凭据、Agent、审批、节点和日志。停用会清除该用户的控制台会话并拒绝网关和节点请求，保留数据。重新启用前请先检查原有授权，停用不撤销未过期的令牌。

原工作区继续用 `/mcp`。其他账号从「接入配置」复制完整的 `/w/工作区ID/mcp` 地址。反向代理应转发整个站点，包括 `/w/` 和 `/node/`。每个工作区独立使用一个 PostgreSQL schema，实例共享主机、运行器、存储和加密主密钥。仅向可信团队成员开通账号。服务器运维人员可接触全实例数据。

「系统设置 → 整机应用备份」仅实例管理员可见。点「备份一次」会排队等待宿主机检查。每日计划默认关闭，按 UTC 设置，例如果想在北京时间凌晨 3 点运行，选 UTC 19 点。成功后按计划保留最近 1 至 90 份，默认 7 份。手工创建的同类包也参与轮换。

备份目录为 `/opt/relayhub/backups/automatic/`，包含所有工作区的数据库和 `store/`。包未额外加密，务必限制读取权限，异地保存时加密。另行保管 `.env`、`secure/`、节点配置和对应版本的应用。请避开上传和删除制品的时段。用 root 执行以下命令，文件名用实际输出替换。

```sh
cd /opt/relayhub
python3 backup.py create
python3 backup.py verify hub-YYYYMMDDTHHMMSS-xxxxxxxx.tar.gz
```

校验会核对 SHA-256 文件并在临时数据库中做一次实际还原。请预留足够磁盘和内存。只导入自己信任的备份，校验文件本身不能证明来源。可参考 [PostgreSQL 的恢复说明](https://www.postgresql.org/docs/current/app-pgrestore.html)。

**恢复会整体替换所有工作区。** 先将当前数据另存到轮换目录以外，核对与备份匹配的连接密钥，暂停入口及节点，等待任务结束。维护窗口内，在上述目录执行以下命令。

```sh
python3 backup.py restore hub-YYYYMMDDTHHMMSS-xxxxxxxx.tar.gz --confirm-replace-all-workspaces
```

程序先试恢复，再暂停应用并切换数据库和制品。应用健康检查失败时尝试回退。成功后保留原数据库和 `backups/rh_before_*` 目录，核实后再由运维清理。恢复会清除控制台会话、过期未完成的审批、关闭定时健康检查与每日备份。**备份中的令牌和通知设置也会恢复**，在放开入口前核对账号、撤销过时的凭据，并重新设置检查和备份计划。

## 应用市场、技能依赖与通知

- 「应用市场」提供内置连接器和示例模板。GitHub 导入只在手动预览时访问公开仓库。填项目地址、分支或标签和相对目录，核对[解析到的提交](https://docs.github.com/en/rest/commits/commits#get-a-commit)和文件清单，再填写安装信息。整个仓库的压缩包上限为 20 MiB。若匿名 API 的分支查询额度已用完，可以直接填写完整的 40 位小写提交号。程序不会自动跟踪新版本。先审查代码与锁文件，点「上传并部署」后才会安装并启动。
- 编辑 Skill 时可选择其他 Skill 或工具作为依赖。依赖不会自动授权，循环依赖不能保存。服务停用、依赖缺失或该 Agent 没有相应权限时，相关 Skill 在该 Agent 端隐藏。用「权限预览」检查原因。控制台可按 Agent 搜索工具，客户端也可以调用 `hub__search_tools`，例如 `{"query":"内存"}`。
- 飞书提醒按工作区配置。先设置 HTTPS 的 `PUBLIC_URL`，再按[飞书自定义机器人指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN)获取 Webhook，建议启用签名校验。到「系统设置」录入地址和对应签名密钥。新申请只推送编号和控制台入口。回到对应工作区的「待确认」核对详情，群内无法批准。通知失败不改变审批状态，可在设置页查看最近一次推送结果。
- 如需访问不对公网开放的连接，参照[内网节点指南](NODES.md)在相应网络部署节点。

## 查看调用与排查异常

- **概览** 按浏览器的本地时间统计已记录的工具调用。今天和昨天按小时显示，近 7 天和近 30 天包含今天。P95 表示至少 95% 的调用耗时不高于该数值。总量包括控制台测试和网关目录工具，MCP 服务排行排除网关目录和 Skill，活跃 Agent 只统计带 Agent ID 的外部调用。运行环境一栏显示网关进程能看到的系统负载、内存和 `/store` 所在文件系统的空间。
- **调用日志** 每页 20 条。可按时间、来源、状态、Agent、服务、环境、工具或 ID 筛选。自定义时间含开始时刻，不含结束时刻。点击记录查看版本和错误，关联申请会显示审批状态。导出 CSV 仅包含当前页。日志不存调用参数与返回正文，待审批的请求会另行加密保存。旧日志缺少来源或审批 ID 时无法补齐这些信息。
- **健康检查** 点击「立即检查」可测试单个目标。右侧设置按钮可选每 5、15、30 或 60 分钟检查，首次可能立即运行。任务按顺序执行，繁忙时可能推迟。连续失败 1 至 5 次可触发站内提醒，默认 2 次，手动检查也计数。检查成功后自动消除提醒。停用服务或连接会暂停检查，检查失败不会自动停用服务。
- **检查范围** SSH、MySQL、Redis 测试连接，云解析检查配置的域名，托管和远程服务读取并比对工具清单。托管检查会启动程序。小红书请在账号页检查登录状态。概览和铃铛还会提醒待确认操作及 7 天内到期或已过期的令牌。

## 复用授权

在「Agent 接入」新增 Agent 或编辑授权时，从下拉框选一个现有 Agent 或模板。核对工具、环境和技能，点「复制到当前授权」替换勾选，再按需调整。**点击「保存授权」才会更新 Agent**。令牌和名称不会复制，来源后续变更也不会同步。

要保存一套常用权限，先勾选工具或技能，点「将当前授权存为模板」，例如「测试环境只读」。保存或删除模板不会更改已有 Agent。资源被删除、连接被替换、服务重新发布导致授权失效时，请重新核对并生成模板。

## 运行凭据

- 远程接入时点「＋ Bearer」只填令牌，或点「＋ 请求头」添加 `X-API-Key` 等请求头。托管服务点「＋ 添加变量」，使用 `APP_KEY` 这样的业务变量名。不可覆盖运行器、解释器或系统变量。单个服务最多 12 项，每项最多 2048 个字符，配置合计不超过 12 KB。
- 值用连接加密密钥加密保存在 PostgreSQL 中。编辑时留空沿用原值，移除后保存即删除该项。换地址、换包或换入口时需要重填或移除。修改凭据后要重新授权并检查定时计划。回滚不会恢复历史密钥。若回滚涉及目标变化，先移除当前配置，再回滚或重新发布目标版本并提供相应凭据。
- 只给可信的程序和远程端点提供必要权限。上游代码可读取收到的值，拥有 Docker 管理权限的人也能查看运行中容器的环境变量。不要把凭据写入描述、工具定义、Skill、服务包或返回结果。

## 第一次调用

1. 进入“Agent 接入”，新增 Agent，展开所需服务，为每个环境勾选工具，也可单独勾选 Skill。「权限预览」会显示实际清单。打开“接入配置”，签发 90 天独立令牌并安全保存。服务端只保存摘要，轮换默认立即撤销旧令牌，也可保留上一枚 15 分钟、1 小时或 24 小时，最晚不超过原有效期。再次轮换只保留最近上一枚，主动撤销会同时停用新旧令牌。
2. 按客户端复制配置，Codex 需把令牌放入示例中指定的环境变量，VS Code 会在连接时提示输入。公网入口启用后请核对 HTTPS 域名和完整工作区路径。不要在明文公网连接中发送令牌。
3. 客户端重新列出工具，先调用 hub__list_mcps 查看已授权服务。使用 hub__list_skills 查找授权技能，再调用 hub__read_skill 读取已授权的技能标识。技能正文不授予额外权限，也不会自动安装到本地。
4. 服务详情的测试按钮会执行真实操作。检查调用日志中的 Agent、工具、耗时及结果。权限按服务、环境和工具授予，换包、改服务入口、变更工具定义或技能正文后要重新授权。

## 查看 Agent 活动与导出 Skill

「Agent 接入」在页面可见且未打开弹窗时每 15 秒刷新。最近访问表示通过令牌鉴权的请求，包括握手和工具发现。最近调用显示最后写入日志的外部工具请求，悬停可查看具体时间。需要审批的工具返回成功只表示请求已受理，执行结果请看「待确认」。管理台试调和升级前缺少 Agent ID 的日志不计入外部 Agent 活动。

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

以下规则用于内置 SSH 的运维操作。[内网节点的专用目录](NODES.md#让助手直接读写文本文件)单独授权，节点的 `file_write` 会直接执行。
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
- 服务按调用启动，默认无网络、只读根目录、限制内存和进程。单个调用内完成工具发现和执行。不支持跨请求常驻状态、客户端文件系统、脚本自动执行或上游交互式授权。可通过[域名白名单与本地套接字](MCP-IMPORT.md#05-运行边界)访问外部 API，也可接入支持 Bearer 或自定义请求头的公网 HTTPS MCP，限公共 IPv4、443 端口、无重定向。
- Skill 支持 SKILL.md 或包含该文件的 ZIP，浏览器仅提交展示字段和正文。附带脚本和资源不分发。
- 版本历史可回滚最近 30 个记录。删除会撤销授权和移除当前资源，历史版本与包保留。调用日志默认保留 30 天，管理审计单独保存。监控磁盘；当前没有自动清理旧制品、异机备份或高可用切换。
