# RelayHub

**给 AI 助手一个入口，分别决定它们能用哪些工具。**

[English](README.en.md) · [安装与使用手册](GUIDE.md) · [上传自己的 MCP](MCP-IMPORT.md) · [阿里云 DNS](ALIDNS.md) · [Apache-2.0](LICENSE)

比如你有一个开发助手和一个运维助手。你想让开发助手查测试库的表结构，让运维助手看服务器内存，又不希望它们拿到数据库密码或 SSH 私钥。

把连接配在自己的 RelayHub 服务器上，再给两个助手各发一个令牌。它们使用同一个 `/mcp` 地址，能看到和调用的工具由你分别勾选。以后换电脑或增加客户端，只需填网关地址和对应的令牌。

![RelayHub 概览，使用演示数据展示近七天的调用、耗时和常用工具](docs/overview.png)

## 它能帮我做什么？

| 你想做的事 | 在控制台怎么做 |
| --- | --- |
| 让 AI 只能查测试库 | 打开「MCP 服务」添加 MySQL 连接，在「Agent 接入」只勾选测试环境的读取工具 |
| 修改数据前先看一眼 | 为指定环境单独开放写入工具。内置 MySQL、Redis 写操作会在「待确认」展示申请，批准后才执行 |
| 把自己写的小工具交给 AI | 上传 Node.js 或 Python 的 ZIP，或者接入已有的 HTTPS MCP 服务 |
| 给新助手沿用同一套权限 | 从其他 Agent 复制授权，或把常用配置存为模板。每个助手仍有自己的令牌 |
| 让助手按团队习惯做事 | 上传 Markdown 格式的 Skill，或导出某个 Agent 专用的调用包 |
| 排查昨天哪次调用失败了 | 从「概览」看趋势，到「调用日志」按时间、助手和工具筛选，再点开详情 |
| 知道哪个服务连不上 | 在「健康检查」手动测试，或按需打开定时检查。连续失败会在控制台提醒 |

这里的 **Agent** 就是一个 AI 助手的接入身份。**MCP** 是助手发现和调用工具的协议。**Skill** 是写给助手的操作说明，不能替它获得额外权限。

## 跑通第一次调用

先用仓库里的「字数统计」示例。只需要自己的 Linux 服务器，无需数据库账号、云厂商密钥或 AI 客户端。

### 1. 在服务器安装

准备一台支持 systemd 的 Linux x86_64 主机，安装 Docker Engine、Compose v2、Git、Python 3、Bash、curl、tar 和 OpenSSL。以下命令用于**首次安装**。先看一遍 [安装脚本](install.sh)，它会创建有 Docker 权限的运行服务，并启动应用和 PostgreSQL。

在服务器以 root 身份运行以下命令。

```sh
git clone https://github.com/io-aoleo/RelayHub.git /opt/relayhub
cd /opt/relayhub
bash install.sh
curl -fsS http://127.0.0.1:18493/healthz
```

看到 `{"ok":true}` 表示应用已经能访问自己的数据库。已有部署请看[升级步骤](GUIDE.md#从旧版升级)，保留原配置、数据卷和密钥。

### 2. 在自己的电脑设置管理员

默认只有服务器本机可以访问控制台。下面用 SSH 把它转到你的电脑。把 `my-server` 换成已核对过的 SSH 主机别名，该账号需要有权在安装目录运行 Docker Compose。

**第一个终端**保持这个连接开启。

```sh
ssh -N -L 18493:127.0.0.1:18493 my-server
```

**第二个终端**在装有 Node.js 24 和 Git 的电脑上运行以下命令。如果本机已有源码，进入项目目录后只需执行最后一行。

```sh
git clone https://github.com/io-aoleo/RelayHub.git
cd RelayHub
node create-setup.mjs RelayHub-Setup.html | ssh -T my-server "cd /opt/relayhub && docker compose exec -T app node init-admin.mjs"
```

打开本机生成的 `RelayHub-Setup.html`，核对目标为 `http://127.0.0.1:18493`，点击「开始设置」，在 10 分钟内创建管理员。这个文件可以用来初始化账号，请勿分享，用完删除。之后通过 [本机入口](http://127.0.0.1:18493) 登录。

### 3. 上传示例，授权并试一次

1. 打开 **MCP 服务 → 上传 MCP**，选择本机仓库中的 [samples/count.zip](samples/count.zip)。核对运行时是 `Python`，入口是 `main.py`，工具命名空间是 `count`，点击「上传并部署」。
2. 打开 **Agent 接入 → 新增 Agent**，起名「文档助手」。展开刚上传的服务，勾选 `count` 工具，点击「保存授权」。
3. 回到服务详情的 **调用测试**，选择「文档助手」和 `count__count`，填入下面的参数，点击「执行测试」。

```json
{"text":"Hello AI"}
```

你会看到 `characters` 为 **8**、`nonSpace` 为 **7**、`lines` 为 **1**。到「调用日志」还能找到这次控制台测试。测试会真正运行工具，换成其他工具前请先确认它会做什么。

### 4. 接到常用的 AI 客户端

在「Agent 接入」找到文档助手，点 **接入配置 → 签发令牌**，按对应客户端的提示复制配置。令牌有效期 90 天，只显示一次，重新签发会让旧令牌立即失效。

保持 SSH 连接，在同一台电脑的客户端刷新工具列表，然后试试这句话。

> 请通过 RelayHub 的 `count__count` 工具统计「Hello AI」有多少个字符，包括空格。

在「Agent 接入」看到**最近调用**更新，就说明客户端已经通过令牌调用了网关。需要从其他电脑访问时，先按[公网部署说明](GUIDE.md#初始化管理员)配置 HTTPS 和 `PUBLIC_URL`。

## 使用前要知道的几件事

- 适合个人和小团队自托管，目前只有一个管理员。数据存放在自己的 PostgreSQL 和服务器目录中。[备份与日志保留](GUIDE.md#数据和维护)里列出了需要保护的文件。调用日志和审批历史默认保留 30 天。
- 托管程序按需启动，运行时禁止联网。需要访问外部 API 时，可接入远程 HTTPS MCP。令牌和请求头填到[运行凭据](GUIDE.md#运行凭据)里，别写进代码或 ZIP。
- 内置数据库写入和指定运维操作需要人工批准。自行上传或接入的工具由其代码决定行为，授权前请核对来源和用途。定时健康检查默认关闭，检查托管服务会启动上传的程序。

继续阅读[配置 MySQL 与 Redis](GUIDE.md#数据库读写)、[复用授权](GUIDE.md#复用授权)、[导出 Skill](GUIDE.md#查看-agent-活动与导出-skill)或[排查调用异常](GUIDE.md#查看调用与排查异常)。
