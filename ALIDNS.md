# RelayHub 阿里云 DNS MCP

接入地址为你部署的网关，例如 `https://relay.example.com/mcp`，传输使用 Streamable HTTP。管理员在「Agent 接入」展开「阿里云 DNS」并选择所需工具，再为对应 Agent 签发 RelayHub 令牌。只读场景仅选择 zones、list 和 get。为可信 Agent 单独勾选所需写入工具。

### 调用

| 工具 | 用途 | 示例参数 |
| --- | --- | --- |
| `alidns__zones` | 查看服务器允许管理的域名 | `{}` |
| `alidns__list` | 分页查询记录，按主机名或类型精确筛选 | `{"rr":"ai","type":"A"}` |
| `alidns__get` | 核对单条记录 | `{"recordId":"1234567890"}` |
| `alidns__add` | 新增解析 | `{"rr":"demo","type":"A","value":"192.0.2.1","ttl":600}` |
| `alidns__update` | 更新指定字段，保留未修改的值 | `{"recordId":"1234567890","ttl":600}` |
| `alidns__set_status` | 启用或暂停，状态填 Enable 或 Disable | `{"recordId":"1234567890","status":"Disable"}` |
| `alidns__delete` | 按 ID 删除单条记录 | `{"recordId":"1234567890"}` |

示例中的 ID 和测试 IP 需要替换。recordId 使用字符串，避免大整数精度损失。rr 填相对主机名，根域为 @。默认域名取 ALIDNS_ZONES 的第一项，可在工具参数中显式传入 domain。list 默认每页 20 条，支持 page 和 pageSize，单页上限 100。写入支持 A、AAAA、CNAME、TXT、MX、CAA、SRV 和 NS。MX 需要 priority，范围 1 到 50。

### 写入流程

首次调用新增、修改、删除或启停工具时省略 confirm。返回 preview、当前记录、目标参数及一次性 confirm。先请用户核对域名、记录 ID、类型、值、线路和 TTL，再由原 Agent 使用相同参数加上 confirm 调用同一工具。有效期 5 分钟，服务重启后失效。预览后若原记录或权限发生变化，请重新核对。写入超时应先查询云端状态，避免重复提交。

这一步用于防止误操作。拥有写权限的 Agent 技术上可自行提交 confirm，系统不会额外核验人类审批。生产自动化应在客户端设置人工审批，尤其是根域、网关地址、通配符、NS 和邮件记录。

### 部署和维护

此组件通过内置服务注册到网关。普通上传容器保持无网络、只读运行。服务只向 alidns.aliyuncs.com 发送受支持的请求，禁止重定向。网关服务端按 ALIDNS_ZONES 限定域名，在 .env 中填写你控制的域名（多个域名用逗号分隔），再执行 `docker compose up -d app`。阿里云 RAM 实际权限单独由云端策略控制，应用内的域名限制不会收窄 RAM 本身的权限。

密钥文件位于 ECS 的 `/opt/relayhub/secure/aliyun-dns/credentials.json`，只读挂载给 app。禁止放入 dist、样例包、镜像、日志、聊天、Agent 参数或 Git。安装脚本 install-dns-key.py 仅读取新 CSV 的标准输入，要求在服务端创建 root 所有的 secure 目录及组为 10001 的 aliyun-dns 子目录。它不会覆盖已有文件。仅在无配置的首次部署使用。

在 /opt/relayhub 中执行以下命令。第一条只检查读取权限。第二条注册或更新服务，若工具或域名范围变化则清除原授权，管理员需要重新分配。

```sh
docker compose exec -T app node register-dns.mjs --check
docker compose exec -T app node register-dns.mjs
```

开发机执行 `npm ci` 和 `npm test` 检查类型并生成控制台。

参考 [阿里云签名规范](https://help.aliyun.com/zh/sdk/product-overview/v3-request-structure-and-signature)、[DNS 权限策略](https://help.aliyun.com/zh/dns/alibaba-cloud-dns-custom-permission-policy-reference-dns) 与 [RAM 密钥轮转](https://help.aliyun.com/zh/ram/user-guide/rotate-accesskey-pairs-of-ram-users)。
