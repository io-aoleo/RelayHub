import { CreateNode, AddUser } from "./management";
import { Github, Requirements } from "./market";
import { BindingEditor } from "./access-presets";
import { Notices, CheckOptions } from "./health.jsx";
import { approvalName, sourceName } from "./insights.jsx";
import { Review, RedAccount } from "./operations-ui";
import {
  Connections,
  Environment,
  Manual,
  Access,
  Assign,
  Preview,
} from "./environments";
import { api } from "./api";
import React, { useState, useEffect, useRef } from "react";
import {
  CloudUpload,
  X,
  FileCheck2,
  ArrowRight,
  Pencil,
  Play,
  AlertTriangle,
  ChevronRight,
  BookOpen,
  Download,
} from "lucide-react";
import { unzipSync, strFromU8 } from "fflate";
import { parse } from "yaml";
import { validURL, qualified, clock, routesFor, isConnector } from "./data";
import { useHub, CopyButton, Status } from "./main";
import { Mark } from "./art";
export function Modal({ title, children, actions, submit, wide = false }) {
  const { open, msg } = useHub(),
    ref = useRef();
  useEffect(() => {
    let node = ref.current;
    node.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      node.close();
      document.body.style.overflow = "";
    };
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      className={wide ? "wide" : ""}
      onCancel={() => open(null)}
      onClick={(e) => {
        if (e.target === ref.current) open(null);
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit?.();
        }}
      >
        <div className="dialogHead">
          <h2>{title}</h2>
          <button
            autoFocus
            type="button"
            className="icon"
            title="关闭"
            onClick={() => open(null)}
          >
            <X size={19} />
          </button>
        </div>
        <div className="dialogBody">{children}</div>
        {actions && <div className="dialogFoot">{actions}</div>}
      </form>
      {msg && (
        <div role="status" className="toast">
          {msg}
        </div>
      )}
    </dialog>
  );
}
export function Buttons({ submit = "保存", danger = false, disabled = false }) {
  const { open } = useHub();
  return (
    <>
      <button className="btn" type="button" onClick={() => open(null)}>
        取消
      </button>
      <button
        disabled={disabled}
        className={"btn " + (danger ? "danger" : "primary")}
      >
        {submit}
      </button>
    </>
  );
}
function parseSkill(src) {
  const m = src
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .match(/^---[ \t]*\n([\s\S]+?)\n---[ \t]*(?:\n|$)([\s\S]*)$/);
  if (!m) throw Error("SKILL.md 需要用 --- 包围的 YAML 元数据。");
  const meta = parse(m[1], { schema: "core", maxAliasCount: 0 });
  if (typeof meta?.name !== "string" || typeof meta?.description !== "string")
    throw Error("SKILL.md 缺少 name 或 description。");
  return {
    ns: meta.name,
    name: meta.name,
    desc: meta.description,
    body: m[2].trim(),
    ver: String(meta.metadata?.version || "1.0.0").replace(/^v/, ""),
  };
}
function ImportLinks({ remote = false }) {
  return (
    <div className="importLinks">
      <a
        href={remote ? "/mcp-import.html#s06" : "/mcp-import.html"}
        target="_blank"
        rel="noreferrer"
        className="link"
      >
        <BookOpen size={15} />
        MCP 导入规范
      </a>
      {!remote && (
        <>
          <a href="/samples/count.zip" className="link" download>
            <Download size={14} />
            Python 示例
          </a>
          <a href="/samples/time.zip" className="link" download>
            <Download size={14} />
            Node.js 示例
          </a>
        </>
      )}
    </div>
  );
}
function Editor() {
  const { modal, db, save, open, toast } = useHub(),
    i = modal.item,
    kind = i?.kind || modal.kind,
    mode = i?.mode || modal.mode,
    skill = kind === "skill",
    host = mode === "host";
  const [variables, configure] = useState(i?.bindings || []);
  const [zip, setZip] = useState(null);
  const autoFields = useRef({});
  const [domains, editDomains] = useState((i?.domains || []).join("\n"));
  const allowed = [
    ...new Set(
      domains
        .trim()
        .toLowerCase()
        .split(/[\s,，]+/)
        .filter(Boolean),
    ),
  ].sort();
  const policyChanged =
    JSON.stringify(allowed) !== JSON.stringify(i?.domains || []);
  useEffect(() => {
    if (modal.source) void read(modal.source);
  }, []);
  const [paths, rememberPaths] = useState(null);
  const [packageProblem, blockUpload] = useState(false);
  const [f, set] = useState(
    i
      ? { ...i, tools: i.tools?.join(", ") }
      : {
          name: "",
          desc: "",
          ns: "",
          ver: "1.0.0",
          entry: "index.js",
          runtime: "Node.js",
          body: "",
          url: "",
          file: "",
          tools: "",
          status: "live",
        },
  );
  const [error, warn] = useState(""),
    [busy, load] = useState(false),
    [hover, over] = useState(false);
  const patch = (diff) => {
    set((prev) => ({ ...prev, ...diff }));
    warn("");
  };
  const attr = (key) => ({
    value: f[key] || "",
    onChange: (e) => patch({ [key]: e.target.value }),
    required: true,
  });
  async function read(file) {
    if (!file || busy) return;
    load(true);
    warn("");
    try {
      let parsed = {};
      if (!file.size || file.size > 20 * 1024 * 1024)
        throw Error("请选择不超过 20 MB 的非空文件。");
      if (/\.zip$/i.test(file.name)) {
        let entries = [],
          total = 0,
          mdCount = 0;
        const data = unzipSync(new Uint8Array(await file.arrayBuffer()), {
          filter: ({ name, originalSize }) => {
            if (
              /(^\/|\\|(^|\/)\.\.(\/|$))/.test(name) ||
              entries.length >= 1200 ||
              (total += originalSize) > 1e8
            )
              throw Error("文件路径、数量或解压大小不符合限制。");
            if (!skill) {
              if (entries.includes(name))
                throw Error("压缩包中有重复路径，请检查 " + name);
              if (originalSize > 24000000)
                throw Error("单个文件解压后不能超过 24 MB。");
              if (
                name.length > 240 ||
                name.includes(":") ||
                /(^|\/)(\.{1,2}|\.npmrc|\.env[^/]*|\.git|node_modules|\.deps)(\/|$)/i.test(
                  name,
                ) ||
                /\.(zip|tar|tgz|gz|rar|7z)$/i.test(name)
              )
                throw Error("请移除不允许的文件或目录：" + name);
            }
            entries.push(name);
            if (!skill && name === "package.json" && originalSize <= 1048576)
              return true;
            if (skill && /^(?:[^/]+\/)?SKILL\.md$/.test(name)) {
              if (++mdCount > 1 || originalSize > 131072)
                throw Error("请仅包含一个不超过 128 KB 的 SKILL.md。");
              return true;
            }
            return false;
          },
        });
        if (skill) {
          const md = Object.values(data)[0];
          if (!md) throw Error("未在根目录或一级目录中找到 SKILL.md。");
          parsed = parseSkill(strFromU8(md));
        } else {
          let entry =
            entries.find((x) =>
              /^(?:[^/]+\/)?(index|server|main)\.(js|mjs|cjs|py)$/.test(x),
            ) || entries.find((x) => /\.(js|mjs|cjs|py)$/.test(x));
          if (!entry)
            throw Error("支持包含 .js、.mjs、.cjs 或 .py 入口的 ZIP 包。");
          if (data["package.json"] && !entry.endsWith(".py")) {
            let pkg;
            try {
              pkg = JSON.parse(strFromU8(data["package.json"]));
            } catch {
              throw Error("根目录的 package.json 不是有效 JSON。");
            }
            if (
              Object.keys(pkg?.dependencies || {}).length &&
              !entries.includes("package-lock.json")
            )
              throw Error(
                "发现 Node.js 生产依赖，请将 v3 package-lock.json 放在 ZIP 根目录。",
              );
          }
          rememberPaths(entries);
          blockUpload(false);
          const name = file.name.replace(/\.zip$/i, "");
          const inferred = modal.preset || {
            name: name.slice(0, 64),
            ns: name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .slice(0, 24)
              .replace(/^-|-$/g, ""),
            desc: (name + " 提供的 MCP 工具").slice(0, 160),
          };
          parsed = {
            entry,
            runtime: entry.endsWith(".py") ? "Python" : "Node.js",
          };
          for (const key of Object.keys(inferred)) {
            if (!f[key] || autoFields.current[key] === f[key])
              parsed[key] = inferred[key];
          }
          autoFields.current = inferred;
        }
      } else if (skill && /\.md$/i.test(file.name) && file.size <= 131072)
        parsed = parseSkill(await file.text());
      else
        throw Error(
          skill
            ? "请选择 128 KB 内的 SKILL.md 或 ZIP。"
            : "请选择 ZIP 服务包。",
        );
      if (i) {
        parsed.ns = i.ns;
        parsed.name = i.name;
      }
      if (!skill) setZip(file);
      patch({ ...parsed, file: file.name });
    } catch (e) {
      if (!skill) {
        blockUpload(true);
        setZip(null);
        rememberPaths(null);
        set((prev) => ({ ...prev, file: "" }));
      }
      warn("读取失败。" + e.message.slice(0, 120));
    } finally {
      load(false);
    }
  }
  const title =
    (i ? "编辑" : host ? "上传" : skill ? "新建" : "接入远程") +
    (skill ? " Skill" : " MCP");
  async function submit() {
    const name = f.name.trim(),
      ns = f.ns.trim(),
      desc = f.desc.trim(),
      ver = f.ver.trim().replace(/^v/, "");
    if (
      name.length > 64 ||
      desc.length > (skill ? 1024 : 160) ||
      ver.length > 24
    )
      return warn("请缩短名称、描述或版本号。");
    if (!name || !desc || !ver || !/^\d+(?:\.\d+){0,2}(?:-[\w.-]+)?$/.test(ver))
      return warn("请填写名称、描述和版本号，例如 1.0.0。");
    if (host && (!f.file || packageProblem))
      return warn("请先选择有效的文件。");
    if (host && !skill && paths && !paths.includes(f.entry))
      return warn("ZIP 中找不到该入口，请核对相对路径和大小写。");
    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ns) ||
      ns.length > (skill ? 64 : 24) ||
      ns === "hub"
    )
      return warn("标识请使用小写字母、数字或单个连接符，hub 为保留标识。");
    if (
      db.items.some(
        (x) =>
          x.kind === kind &&
          x.id !== i?.id &&
          (x.ns === ns || x.name.toLowerCase() === name.toLowerCase()),
      )
    )
      return warn("该名称或标识已存在，请换一个。");
    if (skill && !f.body.trim()) return warn("请填写技能说明。");
    if (!skill && !host && !validURL(f.url))
      return warn("需要有效的 HTTPS 地址，不能带凭证、参数或片段。");
    if (
      !skill &&
      host &&
      (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(f.entry) ||
        f.entry.includes("..") ||
        f.entry.startsWith("/") ||
        !(f.runtime === "Python" ? /\.py$/ : /\.[cm]?js$/).test(f.entry))
    )
      return warn("请检查入口文件的相对路径及运行时。");
    const data = { ...f, name, ns, desc, ver, kind, mode };
    if (!skill) data.variables = variables;
    if (host && !skill) data.domains = allowed;
    delete data.defs;
    delete data.tools;
    load(true);
    try {
      const r = await save(
        "resources" + (i ? "/" + i.id : ""),
        "POST",
        data,
        zip,
      );
      open({ type: "detail", item: r.items.find((x) => x.id === r.updated) });
      toast(r.review ? "内容已更改，请重新授权" : "已保存");
    } catch (e) {
      warn(e.message);
    } finally {
      load(false);
    }
  }
  return (
    <Modal
      title={title}
      submit={submit}
      actions={
        <Buttons
          disabled={busy}
          submit={
            busy
              ? "处理中…"
              : i
                ? "保存修改"
                : skill
                  ? "保存 Skill"
                  : host
                    ? "上传并部署"
                    : "检测并接入"
          }
        />
      }
    >
      <div className="hint">
        {skill
          ? "保存说明正文、展示字段和依赖。修改正文或依赖需要重新授权。"
          : host
            ? "请上传可信的 stdio MCP 项目，依赖清单放在 ZIP 根目录。默认禁用网络，更换包或网络策略后需重新授权。"
            : "连接公网 HTTPS MCP 地址，可单独添加 Bearer 或 X- 请求头。"}
      </div>
      {modal.commit && (
        <small className="wrapCode">导入提交 {modal.commit}</small>
      )}
      {!skill && <ImportLinks remote={!host} />}
      {host && (
        <label
          className={"drop " + (hover ? "hover" : "")}
          onDragOver={(e) => {
            e.preventDefault();
            over(true);
          }}
          onDragLeave={() => over(false)}
          onDrop={(e) => {
            e.preventDefault();
            over(false);
            read(e.dataTransfer.files[0]);
          }}
        >
          <input
            type="file"
            accept={skill ? ".md,.zip" : ".zip"}
            onChange={(e) => {
              read(e.target.files[0]);
              e.target.value = "";
            }}
          />
          {f.file ? <FileCheck2 /> : <CloudUpload />}
          <strong>
            {busy ? "读取中…" : f.file || "点击选择文件，或拖放到这里"}
          </strong>
          <small>
            {f.file
              ? "点击替换文件"
              : skill
                ? "SKILL.md（128 KB 内）或 ZIP（20 MB 内）"
                : "Node.js / Python 项目 · ZIP 格式，最大 20 MB"}
          </small>
        </label>
      )}
      {host && !skill && paths && (
        <>
          <div className="packageInfo">
            {paths.filter((x) => !x.endsWith("/")).length} 个文件 · {f.runtime}{" "}
            · 入口 <code>{f.entry}</code>
          </div>
          {!paths.includes(f.entry) && (
            <div className="warning">
              找不到入口，请在下方填写 ZIP 内实际路径。
            </div>
          )}
          {paths.some(
            (x) =>
              /\/(package\.json|requirements\.txt)$/.test(x) &&
              !paths.includes(x.split("/").pop()),
          ) && (
            <div className="warning">
              检测到子目录下的依赖清单。只有根目录的清单会触发安装，请检查是否多压了一层目录。
            </div>
          )}
        </>
      )}
      <div className="pair">
        <label>
          显示名称
          <input
            {...attr("name")}
            maxLength="64"
            placeholder={skill ? "文档摘要" : "My Search"}
          />
        </label>
        <label>
          版本
          <input {...attr("ver")} maxLength="24" placeholder="1.0.0" />
        </label>
      </div>
      <label>
        {skill ? "技能标识" : "工具命名空间"}
        <input
          {...attr("ns")}
          disabled={!!i}
          maxLength={skill ? 64 : 24}
          placeholder={skill ? "document-summary" : "my-search"}
        />
      </label>
      <label>
        描述
        <textarea
          {...attr("desc")}
          rows="2"
          maxLength={skill ? 1024 : 160}
          placeholder="简述用途与使用场景"
        />
      </label>
      {skill ? (
        <label>
          技能说明（Markdown）
          <textarea
            {...attr("body")}
            rows="6"
            maxLength="131072"
            placeholder="输入 Agent 应遵循的步骤…"
          />
        </label>
      ) : (
        <>
          {host ? (
            <div className="pair">
              <label>
                运行时
                <select
                  value={f.runtime}
                  onChange={(e) =>
                    patch({
                      runtime: e.target.value,
                      entry:
                        e.target.value === "Python" ? "main.py" : "index.js",
                    })
                  }
                >
                  <option>Node.js</option>
                  <option>Python</option>
                </select>
              </label>
              <label>
                启动入口
                <input {...attr("entry")} maxLength="160" />
              </label>
            </div>
          ) : (
            <label>
              远程地址 · Streamable HTTP
              <input
                type="url"
                {...attr("url")}
                placeholder="https://example.com/mcp"
              />
            </label>
          )}
        </>
      )}
      {skill && (
        <Requirements
          item={f}
          change={(dependencies) => patch({ dependencies })}
        />
      )}
      {!skill && host && (
        <section className="preset">
          <label>
            允许访问的 HTTPS 域名
            <textarea
              aria-label="允许访问的 HTTPS 域名"
              value={domains}
              onChange={(e) => editDomains(e.target.value)}
              rows={2}
              placeholder="留空禁止出网，例如 api.example.com"
            />
          </label>
          <small>
            每行一个，最多 8 个。程序需通过 RELAYHUB_HTTPS_SOCKET 请求指定域名的
            443 端口。修改后重填凭据。
          </small>
        </section>
      )}
      {!skill && (
        <BindingEditor
          values={variables}
          host={host}
          existing={i?.bindings}
          change={configure}
          changed={
            !!zip ||
            policyChanged ||
            (host ? i?.entry !== f.entry : i?.url !== f.url)
          }
        />
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={f.status === "live"}
          onChange={(e) =>
            patch({ status: e.target.checked ? "live" : "idle" })
          }
        />
        启用{skill ? "技能" : "服务"}
      </label>
      {error && (
        <div className="errorText" role="alert">
          {error}
        </div>
      )}
    </Modal>
  );
}
function Detail() {
  const {
      modal: { item: i },
      db,
      open,
      toggle,
      save,
      toast,
    } = useHub(),
    skill = i.kind === "skill",
    agents = db.agents.filter((a) => a.grants.includes(i.id));
  const [agent, choose] = useState(agents[0]?.id || ""),
    [tool, pick] = useState(
      skill ? "hub__read_skill" : qualified(i, i.tools[0]),
    ),
    [result, report] = useState("");
  const [args, input] = useState("{}"),
    [busy, wait] = useState(false),
    [versions, setVersions] = useState([]);
  const selected = db.agents.find((a) => a.id === agent);
  const environments = (db.profiles || []).filter(
    (p) =>
      p.enabled &&
      p.resource === i.id &&
      selected?.scope?.[i.id]?.environments?.[p.id]?.includes(
        tool.slice(i.ns.length + 2),
      ),
  );
  useEffect(() => {
    if (i.mode === "node") {
      const op = tool.slice(i.ns.length + 2);
      input(
        JSON.stringify(
          op === "file_write"
            ? { file: "notes.txt", content: "" }
            : op === "file_read"
              ? { file: "notes.txt" }
              : {},
          null,
          2,
        ),
      );
      return;
    }
    if (!isConnector(i)) return;
    const example = { connection: environments[0]?.alias || "" };
    if (["mysql__select_rows", "mysql__describe_table"].includes(tool))
      example.table = "orders";
    if (tool === "mysql__select_rows")
      Object.assign(example, { columns: ["id"], limit: 5 });
    if (["redis__get", "redis__ttl", "redis__type"].includes(tool))
      example.key = "app:example";
    if (tool === "mysql__insert_row")
      Object.assign(example, { table: "orders", values: { status: "draft" } });
    if (tool === "mysql__update_row")
      Object.assign(example, {
        table: "orders",
        where: { id: 1 },
        values: { status: "paid" },
      });
    if (tool === "mysql__delete_row")
      Object.assign(example, { table: "orders", where: { id: 1 } });
    if (
      [
        "redis__set",
        "redis__delete",
        "redis__expire",
        "redis__persist",
      ].includes(tool)
    )
      example.key = "app:example";
    if (tool === "redis__set") example.value = "hello";
    if (tool === "redis__expire") example.ttlSeconds = 600;
    if (tool.endsWith("__request_status")) example.requestId = "";
    input(JSON.stringify(example, null, 2));
  }, [agent, tool]);
  async function test() {
    let parsed;
    try {
      parsed = JSON.parse(args);
    } catch {
      return report("请填写合法的 JSON 参数");
    }
    wait(true);
    try {
      const r = await api("v1/test", "POST", {
        agent,
        name: selected?.lazy && !skill ? "hub__call_tool" : tool,
        args: skill
          ? { name: i.ns }
          : selected?.lazy
            ? { name: tool, arguments: parsed }
            : parsed,
      });
      report(
        (r.isError ? "失败 · " : "成功 · ") +
          r.content.map((t) => t.text || JSON.stringify(t)).join("\n"),
      );
    } catch (e) {
      report(e.message);
    } finally {
      wait(false);
    }
  }
  async function rollback(v) {
    if (!confirm("切换到选定版本？服务或技能内容变化时会清除对应授权。"))
      return;
    try {
      const r = await save("resources/" + i.id + "/rollback", "POST", {
        version: v.uid,
      });
      open(null);
      toast(r.review ? "已回滚，请重新授权" : "已回滚");
    } catch {}
  }
  return (
    <Modal
      title={skill ? "Skill 详情" : "服务详情"}
      wide
      actions={
        <>
          {!isConnector(i) && (
            <button
              type="button"
              className="btn red left"
              onClick={() => open({ type: "delete", item: i })}
            >
              删除
            </button>
          )}
          {!skill && (
            <button
              type="button"
              className="btn"
              onClick={() => open({ type: "manual", item: i })}
            >
              使用指南
            </button>
          )}
          <button type="button" className="btn" onClick={() => toggle(i)}>
            {i.status === "live"
              ? "停用"
              : i.status === "error"
                ? "重试连接"
                : "启用"}
          </button>
          {i.mode !== "builtin" && i.mode !== "node" && (
            <button
              className="btn primary"
              type="button"
              onClick={() => open({ type: "edit", item: i })}
            >
              <Pencil />
              编辑
            </button>
          )}
        </>
      }
    >
      <div className="detailHead">
        <Mark item={i} />
        <div className="grow">
          <h2>{i.name}</h2>
          <small>
            v{i.ver} · {i.ns}
          </small>
        </div>
        <Status item={i} />
      </div>
      <p>{i.desc}</p>
      {i.status === "error" && (
        <div className="errorText">
          工具定义发生变化或服务不可用，请检查服务再重试。
        </div>
      )}
      {isConnector(i) && <Connections item={i} />}
      <dl>
        {!skill &&
          !isConnector(i) &&
          (i.mode === "builtin" ? (
            <>
              <dt>允许的域名</dt>
              <dd>
                {i.defs
                  .find((d) => d.name === "list")
                  ?.inputSchema.properties.domain.enum.join("、")}
              </dd>
              <dt>接入方式</dt>
              <dd>内置服务 · 服务器密钥</dd>
            </>
          ) : i.mode === "node" ? (
            <>
              <dt>执行节点</dt>
              <dd>
                {db.nodes.find((n) => n.id === i.nodeId)?.name} ·{" "}
                {i.offer.alias}
              </dd>
            </>
          ) : i.mode === "remote" ? (
            <>
              <dt>远程地址</dt>
              <dd>{i.url}</dd>
            </>
          ) : (
            <>
              <dt>HTTPS 出网</dt>
              <dd>{i.domains?.join("、") || "关闭"}</dd>
              <dt>托管服务包</dt>
              <dd>{i.file}</dd>
              <dt>启动入口</dt>
              <dd>
                {i.runtime} · {i.entry}
              </dd>
            </>
          ))}
        <dt>最近更新</dt>
        <dd>{clock(i.time)}</dd>
        <dt>已授权 Agent</dt>
        <dd>
          {agents.map((a) => a.name).join("、") || "暂无"}　
          <button
            className="link"
            type="button"
            onClick={() => open({ type: "assign", item: i })}
          >
            管理授权
          </button>
        </dd>
      </dl>
      {skill ? (
        <>
          <h3>技能说明</h3>
          {!!i.dependencies?.length && (
            <p>所需权限　{i.dependencies.join("、")}</p>
          )}
          <pre>{i.body}</pre>
        </>
      ) : (
        <>
          <h3>可发现工具 · {i.tools.length}</h3>
          <div className="toolNames">
            {i.tools.map((t) => (
              <code key={t}>
                {qualified(i, t)}
                <CopyButton value={qualified(i, t)} />
              </code>
            ))}
          </div>
        </>
      )}
      <button
        type="button"
        className="link"
        onClick={async () => {
          try {
            setVersions(
              versions.length ? [] : await api("v1/versions/" + i.id),
            );
          } catch (e) {
            toast(e.message);
          }
        }}
      >
        {versions.length ? "收起版本记录" : "查看版本记录"}
      </button>
      {versions.map((v, n) => (
        <div className="history" key={v.uid}>
          <code>
            v{v.ver} · {clock(v.created)}
          </code>
          {n && i.mode !== "builtin" ? (
            <button type="button" className="link" onClick={() => rollback(v)}>
              回滚
            </button>
          ) : (
            <small>当前版本</small>
          )}
        </div>
      ))}
      {i.mode === "builtin" && i.ns === "alidns" && (
        <div className="hint">
          Agent 只能使用勾选的 DNS 工具。写操作先预览，再用相同参数和 5
          分钟内有效的 confirm 提交。请勿在参数中输入密钥。
        </div>
      )}
      <h3>调用测试</h3>
      <p>
        {i.mode === "node" && i.tools.includes("file_write")
          ? "节点文件写入会直接执行，无需审批。测试前请确认目标和内容。"
          : isConnector(i) && ["mysql", "redis"].includes(i.ns)
            ? "查询会立即执行，写入只提交申请。管理员在「待确认」批准后才会执行。"
            : "将以所选 Agent 的权限实际执行工具，请先确认调用影响。"}
      </p>
      <div className="trial">
        <select
          aria-label="选择 Agent"
          value={agent}
          onChange={(e) => {
            choose(e.target.value);
            report("");
          }}
        >
          <option value="">选择 Agent</option>
          {db.agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        {!skill && (
          <select
            aria-label="选择工具"
            value={tool}
            onChange={(e) => {
              pick(e.target.value);
              if (i.mode === "builtin") {
                const example = {
                  zones: {},
                  list: { rr: "ai", type: "A" },
                  get: { recordId: "请填记录 ID" },
                  add: { rr: "demo", type: "A", value: "192.0.2.10", ttl: 600 },
                  update: { recordId: "请填记录 ID", ttl: 600 },
                  set_status: { recordId: "请填记录 ID", status: "Enable" },
                  delete: { recordId: "请填记录 ID" },
                };
                input(
                  JSON.stringify(
                    example[e.target.value.split("__")[1]] || {},
                    null,
                    2,
                  ),
                );
              }
              report("");
            }}
          >
            {i.tools.map((t) => (
              <option key={t} value={qualified(i, t)}>
                {t}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="btn slim"
          disabled={!agent || busy}
          onClick={test}
        >
          <Play />
          {busy ? "调用中…" : "执行测试"}
        </button>
      </div>
      {!skill && (
        <>
          <label>
            参数 JSON
            {isConnector(i) && (
              <small>
                此工具允许的环境　
                {environments.map((x) => x.alias).join("、") ||
                  "暂无，请检查授权"}
              </small>
            )}
            <textarea
              rows="3"
              value={args}
              onChange={(e) => input(e.target.value)}
            />
          </label>
          <details>
            <summary>输入 Schema</summary>
            <pre>
              {JSON.stringify(
                i.defs.find((d) => qualified(i, d.name) === tool)?.inputSchema,
                null,
                2,
              )}
            </pre>
          </details>
        </>
      )}
      {result && <pre>{result}</pre>}
    </Modal>
  );
}
function Guide() {
  const {
      db,
      modal: { item },
      save,
      go,
    } = useHub(),
    [id, pick] = useState(item?.id || db.agents[0]?.id || ""),
    [client, choose] = useState("Codex");
  const agent = db.agents.find((a) => a.id === id),
    env = "RELAY_TOKEN_" + id.toUpperCase();
  const code =
    client === "Codex"
      ? "[mcp_servers.relayhub]\nurl = " +
        JSON.stringify(db.url) +
        '\nbearer_token_env_var = "' +
        env +
        '"'
      : JSON.stringify(
          {
            servers: {
              relayhub: {
                type: "http",
                url: db.url,
                headers: { Authorization: "Bearer ${input:relay-token}" },
              },
            },
            inputs: [
              {
                type: "promptString",
                id: "relay-token",
                description: "RelayHub · " + (agent?.name || ""),
                password: true,
              },
            ],
          },
          null,
          2,
        );
  const routes = routesFor(agent, db.items, db.profiles);
  const [token, show] = useState("");
  const [grace, setGrace] = useState(0);
  async function issue(revoke) {
    if (
      agent.expires &&
      !confirm(
        revoke
          ? "撤销后，该 Agent 将无法连接。继续？"
          : grace
            ? "仅保留上一枚令牌，最长 " + grace + " 分钟。继续？"
            : "重新签发会立即作废旧令牌。继续？",
      )
    )
      return;
    try {
      const r = await save("agents/" + id + "/token", "POST", {
        revoke,
        grace,
      });
      show(r.secret || "");
    } catch {}
  }
  return (
    <Modal title="Agent 接入指南" wide>
      <div className="hint">令牌仅显示一次，请存入密码管理器。</div>
      {agent && (
        <>
          <label>
            选择 Agent
            <select
              value={id}
              onChange={(e) => {
                show("");
                setGrace(0);
                pick(e.target.value);
              }}
            >
              {db.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          {agent.expires && (
            <label>
              轮换时旧令牌有效期
              <select value={grace} onChange={(e) => setGrace(+e.target.value)}>
                {[
                  [0, "立即失效"],
                  [15, "15 分钟"],
                  [60, "1 小时"],
                  [1440, "24 小时"],
                ].map(([n, label]) => (
                  <option key={n} value={n}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {new Date(agent.graceUntil) > new Date() && (
            <small>
              旧令牌最晚有效至 {clock(agent.graceUntil)}
              。撤销将同时使两枚令牌失效。
            </small>
          )}
          <div className="actions">
            <button
              type="button"
              className="btn slim"
              onClick={() => issue(false)}
            >
              {agent.expires ? "重新签发" : "签发令牌"}
            </button>
            {agent.expires && (
              <button
                className="btn slim red"
                type="button"
                onClick={() => issue(true)}
              >
                撤销令牌
              </button>
            )}
          </div>
          {agent.expires && <small>到期时间　{clock(agent.expires)}</small>}
          {token && (
            <div className="code">
              <CopyButton value={token} caption="复制令牌" />
              <pre className="secret">{token}</pre>
            </div>
          )}
          <div className="client">
            {["Codex", "VS Code"].map((c) => (
              <button
                type="button"
                key={c}
                className={"btn slim " + (client === c ? "primary" : "")}
                onClick={() => choose(c)}
              >
                {c}
              </button>
            ))}
          </div>
          <p>
            {client === "Codex"
              ? "将下方配置合并到 ~/.codex/config.toml。启动前把该 Agent 的访问令牌注入环境变量 " +
                env +
                "。"
              : "将以下字段合并到 .vscode/mcp.json。连接时按提示输入该 Agent 的访问令牌。"}
          </p>
          <div className="code">
            <CopyButton value={code} caption="复制配置" />
            <pre>{code}</pre>
          </div>
          <h3>初始工具 · {routes.length}</h3>
          <p>
            用 hub__list_mcps 发现服务，hub__get_mcp 读取指南，hub__list_tools
            查看参数。
            {agent.lazy
              ? "通过 hub__call_tool 提交完整工具名和 arguments。"
              : "可按工具名直接调用。"}
          </p>
          <div className="toolNames">
            {routes.map((r) => (
              <code key={r}>{r}</code>
            ))}
            {!routes.length && <small>暂无可用工具</small>}
          </div>
          {routes.includes("hub__read_skill") && (
            <p>
              可读取的技能：
              {db.items
                .filter(
                  (i) =>
                    i.kind === "skill" &&
                    i.status === "live" &&
                    agent.grants.includes(i.id),
                )
                .map((i) => i.ns)
                .join("、")}
              。使用 hub__list_skills 查找，再用 hub__read_skill 读取。
            </p>
          )}
        </>
      )}
      <button className="link" type="button" onClick={() => go("agent")}>
        管理 Agent 和授权 <ArrowRight size={15} />
      </button>
    </Modal>
  );
}
export function Dialogs() {
  const {
    db,
    modal: { item: i, type },
    open,
    save,
    toast,
    go,
    issues,
  } = useHub();
  if (type === "check-options") return <CheckOptions />;
  if (type === "new-node") return <CreateNode />;
  if (type === "new-user") return <AddUser />;
  if (type === "github") return <Github />;
  if (type === "review") return <Review />;
  if (type === "red-account") return <RedAccount />;
  if (type === "edit") return <Editor />;
  if (type === "detail") return <Detail />;
  if (type === "environment") return <Environment />;
  if (type === "manual") return <Manual />;
  if (type === "preview") return <Preview />;
  if (type === "grant") return <Access />;
  if (type === "assign") return <Assign />;
  if (type === "guide") return <Guide />;
  if (type === "delete")
    return (
      <Modal
        title="确认删除"
        submit={async () => {
          try {
            await save((i.kind ? "resources/" : "agents/") + i.id, "DELETE");
            open(null);
            toast("已删除 " + i.name);
          } catch {}
        }}
        actions={<Buttons submit="确认删除" danger />}
      >
        <p>删除「{i.name}」会撤销相关授权，保留历史记录。</p>
      </Modal>
    );
  if (type === "log")
    return (
      <Modal title="调用详情">
        <dl>
          {Object.entries({
            "调用 ID": i.id,
            调用来源: sourceName(i),
            ...(i.version ? { 版本: i.version } : {}),
            ...(i.requestId
              ? { "审批 ID": i.requestId, 审批状态: approvalName(i) }
              : {}),
            调用时间: clock(i.time),
            Agent: i.agent,
            资源: i.service,
            工具: i.tool,
            ...(i.environment ? { 环境: i.environment } : {}),
            耗时: i.ms + " ms",
            调用结果: i.error || "成功",
          }).map(([k, v]) => (
            <React.Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </React.Fragment>
          ))}
        </dl>
        <div className="hint">
          这里只记录调用信息，不保存参数或返回内容。
          {i.requestId &&
            "调用成功只表示请求已处理，实际执行结果请看审批状态。"}
        </div>
        {i.requestId && (
          <button
            type="button"
            className="link"
            onClick={() => go("approvals")}
          >
            查看审批记录
          </button>
        )}
      </Modal>
    );
  if (type === "notice")
    return (
      <Modal title="通知">
        <Notices />
      </Modal>
    );
  if (type === "workspace" || type === "gateway")
    return (
      <Modal title={type === "gateway" ? "统一网关" : db.workspace}>
        <div className="hint">当前已连接自托管网关。</div>
        <dl>
          <dt>当前用户</dt>
          <dd>{db.auth.username} · 管理员</dd>
          <dt>工作区</dt>
          <dd>{db.workspace}</dd>
          <dt>传输方式</dt>
          <dd>Streamable HTTP</dd>
          <dt>网关地址</dt>
          <dd>{db.url}</dd>
          <dt>服务异常</dt>
          <dd>{issues.length} 个</dd>
        </dl>
        <button type="button" className="link" onClick={() => go("settings")}>
          打开系统设置 <ArrowRight size={15} />
        </button>
      </Modal>
    );
  return (
    <Modal title="使用文档">
      <div className="hint">
        管理操作将修改服务器数据。请勿在说明或服务包中保存密钥。
      </div>
      <h3>1　添加 MCP 服务</h3>
      <p>
        上传包含 JavaScript 或 Python 入口的 ZIP 项目，或填写远程 MCP 的 HTTPS
        地址。Node.js 依赖需提供 v3 锁文件，Python
        依赖需固定版本和哈希。上传的程序默认无网络。
      </p>
      <ImportLinks />
      <h3>内置连接和多环境</h3>
      <p>
        打开 SSH、MySQL 或
        Redis，选择「新增连接」。填写环境名称、标识和认证，测试后保存。点击已有环境可更改凭据、停用或删除。SSH
        在首次连接前需核对主机指纹。
      </p>
      <p>
        对于内网主机，直接填写完整内网
        IPv4。连接由网关服务器发起，需先打通至目标的网络。使用 IP 连接并启用 TLS
        时，另填证书域名。
      </p>
      <h3>2　添加 Skill</h3>
      <p>
        新建技能，或导入包含 name 和 description 的
        SKILL.md。仅保存展示字段和正文，不执行附带脚本。
      </p>
      <h3>3　配置 Agent</h3>
      <p>
        进入 Agent
        接入，按环境选择工具。保存后使用「权限预览」检查，并在「接入配置」签发令牌。新增连接需要单独授权。所有客户端共用同一网关地址。
      </p>
      <p>
        用 hub__list_mcps 查询服务和网络类型，hub__get_mcp
        读取使用指南，hub__list_tools 查看可用参数。按需模式通过 hub__call_tool
        调用。
      </p>
      <h3>4　检查路由</h3>
      <p>
        打开服务或技能详情，选择
        Agent，填写参数并点击执行测试。在调用日志中查看授权校验结果。按 /
        聚焦搜索，Esc 关闭弹窗。
      </p>
      <a
        className="link"
        target="_blank"
        href="architecture.html"
        rel="noreferrer"
      >
        阅读架构设计 <ArrowRight size={15} />
      </a>
    </Modal>
  );
}
