# RelayHub

[简体中文](README.md) · [Package format](MCP-IMPORT.md) · [Apache-2.0](LICENSE)

RelayHub is a self-hosted MCP gateway with a Chinese-language admin console. Give an agent one Streamable HTTP endpoint and an individual token. Choose which environments, tools and Markdown skills it can access. The instance owner can create separate workspaces for trusted teammates. Each manages their own connections, agents, skills and private network workers.

For example, let a coding assistant inspect staging tables and check memory on two hosts. Keep production out of its grants. If it needs to update a row, grant the specific write tool and review the requested change in the console.

- Upload Node.js or Python ZIPs. A host runner launches a short-lived container per call with direct networking disabled. An optional Unix socket forwards HTTPS requests to explicitly allowed public domains. Alternatively connect a public HTTPS MCP endpoint. You can provide a Bearer token or an X-prefixed header such as `X-API-Key`. Hosted code can receive application variables at runtime.
- Expose tools directly or let clients discover them using `hub__list_mcps`, `hub__get_mcp`, `hub__list_tools` and `hub__call_tool`.
- Approve built-in MySQL and Redis writes and designated operations individually. A pending request has not executed. The optional Alibaba Cloud DNS integration uses a separate preview and confirmation flow that an authorized agent can complete.
- Publish skill instructions or export an agent-specific ZIP with a Python client. Exported bundles reference an environment variable and contain no bearer token.

## Install

Use a dedicated Linux x86-64 host with systemd, Docker Engine, Compose v2, Python 3, Bash, OpenSSL, curl and tar. Review the installer and runner first. The runner has privileged access to Docker and dependency installation needs network access. Only trusted administrators should upload code.

Place the release in `/opt/relayhub`. As root, run

```sh
cd /opt/relayhub
bash install.sh
docker compose ps
curl -fsS http://127.0.0.1:18493/healthz
```

The installer creates a random database password in `.env` on first run when the file is absent. Keep this password and the separate connection encryption key. Use [.env.example](.env.example) as a reference. Do not overwrite an existing configuration.

## Set up the first administrator

By default the service binds to loopback. On a trusted workstation with Node.js 24 and the project files, substitute a verified SSH host alias with Docker access for `my-server`. Keep the tunnel open in one terminal.

```sh
ssh -N -L 18493:127.0.0.1:18493 my-server
```

In a second terminal, run this from the source directory.

```sh
node create-setup.mjs RelayHub-Setup.html | ssh -T my-server "cd /opt/relayhub && docker compose exec -T app node init-admin.mjs"
```

Open the private HTML file locally. Verify the destination is `http://127.0.0.1:18493` and complete setup within ten minutes of starting. Delete the file after use. The initial verifier expires in seven days and cannot replace an existing administrator.

For public access, terminate TLS at a reverse proxy and set `PUBLIC_URL` to the same HTTPS origin in the server's `.env` and the local setup process. Run `docker compose up -d app` after changing settings. Render an example with `bash https.sh relay.example.com > site.conf`. Adjust certificate paths and upstream networking before enabling the site.

## Connect and operate

Open **MCP 服务** to add a service. Under **Agent 接入**, grant the minimum tools required, preview permissions, and use **接入配置** to issue a token and copy client settings. Copy the displayed URL. The original workspace uses `/mcp` and other workspaces use `/w/<id>/mcp`. Rotation can keep the previous token valid for up to 24 hours within its original lifetime. Use **导出 Skill** to get the optional invocation bundle.

Copy permissions from another agent or save a named template. Review the selected environments before saving. Tokens are never copied.

Use **应用市场** for starter templates and public GitHub imports. **工具搜索** finds tools across services. Skills with missing dependencies stay hidden from the agent. Use **内网节点** to register outbound-only [workers](NODES.md) for SSH, MySQL and Redis. SSH workers can optionally allow direct UTF-8 text writes in a dedicated directory. The node and the agent must both allow `file_write`. Feishu approval notifications and daily full-instance backups are opt-in. Restore is a host CLI operation.

Use **概览** for call trends and latency. **调用日志** searches retained calls and exports the current page as CSV. In **健康检查**, check one target manually or opt in to scheduled checks and in-app alerts. Checking a hosted service starts the uploaded code.

Runtime credentials are encrypted with the connection key and must be re-entered when changing the endpoint, entry point or archive. Only supply them to trusted services. Credential changes revoke existing grants for that service. On upgrade, update and restart the host runner before replacing the app. See the [operator guide in Chinese](GUIDE.md).

Back up PostgreSQL, `store/`, and configuration before upgrades. Protect encryption keys separately. Never remove the database volume during upgrades. Call logs and approval history default to 30 days. Configure `CALL_LOG_RETENTION_DAYS` and `REQUEST_RETENTION_DAYS` independently from 1 to 3650. Administrative audits have no automatic expiry.

For development use Node.js 24, run `npm ci`, then `npm test` for type checking and frontend compilation. The release includes the built console. Third-party notices are embedded in the generated HTML. See [LICENSE](LICENSE) for the project license.
