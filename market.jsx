import React, { useState, useEffect } from "react";
import { ArrowUpRight, CloudDownload, FileCode2 } from "lucide-react";
import { unzipSync, zipSync } from "fflate";
import { Heading, useHub, CopyButton } from "./main";
import { Mark } from "./art";
import { Modal } from "./dialogs";
import { api } from "./api";

const templates = [
  {
    ns: "count",
    name: "字数统计",
    runtime: "Python",
    entry: "main.py",
    desc: "统计字符数、非空白字符数和行数。只使用标准库，适合第一次试用。",
  },
  {
    ns: "time",
    name: "时区时钟",
    runtime: "Node.js",
    entry: "index.js",
    desc: "查询指定时区的本地时间与 UTC 时间。包含 npm 锁文件，适合改写成自己的工具。",
  },
];
function extract(bytes, subdir) {
  const path = subdir.trim().replace(/^\/|\/$/g, "");
  if (
    (path && !/^[\w.-]+(?:\/[\w.-]+)*$/.test(path)) ||
    path.split("/").includes("..")
  )
    throw Error("请填写仓库中的相对目录");
  let root,
    total = 0,
    count = 0;
  const zip = unzipSync(bytes, {
    filter: (entry) => {
      const { name, originalSize } = entry;
      root ??= name.split("/")[0] + "/" + (path ? path + "/" : "");
      if (!name.startsWith(root) || name.endsWith("/")) return false;
      const relative = name.slice(root.length);
      if (/(^|\/)(?:\.|node_modules\/|__pycache__\/)/.test(relative))
        return false;
      if (
        ++count > 1200 ||
        (total += originalSize) > 100000000 ||
        originalSize > 24000000 ||
        relative.includes("\\") ||
        relative.includes(":") ||
        relative.includes("..") ||
        relative.startsWith("/")
      )
        throw Error("目录超限或路径无效，请选择更小的项目目录");
      return true;
    },
  });
  const files = Object.entries(zip).map(([name, data]) => [
    name.slice(root.length),
    data,
  ]);
  if (!files.length) throw Error("目录中没有可导入文件，请核对路径和大小写");
  return {
    bytes: zipSync(Object.fromEntries(files), { level: 1 }),
    files: files.map((x) => x[0]),
  };
}
export function Github() {
  const { open } = useHub(),
    [repo, set] = useState(""),
    [ref, version] = useState(""),
    [dir, path] = useState(""),
    [busy, wait] = useState(false),
    [result, preview] = useState(null),
    [error, warn] = useState("");
  async function submit() {
    if (busy) return;
    if (result) {
      open({
        type: "edit",
        kind: "service",
        mode: "host",
        source: result.file,
        commit: result.sha,
      });
      return;
    }
    wait(true);
    warn("");
    try {
      const r = await fetch("/api/v1/github", {
        method: "POST",
        headers: { "X-Relay": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ repo, ref: ref.trim() || "HEAD" }),
      });
      if (!r.ok) throw Error((await r.json()).error);
      const sha = r.headers.get("X-Commit");
      const { bytes, files } = extract(
        new Uint8Array(await r.arrayBuffer()),
        dir,
      );
      const filename =
        repo
          .replace(/\/$/, "")
          .split("/")
          .pop()
          .replace(/\.git$/, "") + ".zip";
      preview({
        sha,
        files,
        file: new File([bytes], filename, { type: "application/zip" }),
      });
    } catch (e) {
      warn(e.message || "下载失败，请核对仓库和压缩包大小");
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title="从 GitHub 导入"
      submit={submit}
      actions={
        <>
          <button
            className="btn"
            type="button"
            onClick={() => (result ? preview(null) : open(null))}
          >
            {result ? "返回" : "取消"}
          </button>
          <button disabled={busy} className="btn primary">
            {result ? "填写安装信息" : busy ? "正在读取…" : "预览文件"}
          </button>
        </>
      }
    >
      {result ? (
        <>
          <h3>已固定到提交</h3>
          <code className="wrapCode">{result.sha}</code>
          <p>
            已选择 {result.files.length} 个文件。请先
            <a
              className="link"
              target="_blank"
              rel="noreferrer"
              href={
                repo
                  .trim()
                  .replace(/\/$/, "")
                  .replace(/\.git$/, "") +
                "/tree/" +
                result.sha
              }
            >
              检查源代码
            </a>
            ，确认无密钥和私有数据。
          </p>
          <pre>{result.files.join("\n")}</pre>
        </>
      ) : (
        <>
          <label>
            公开仓库地址
            <input
              type="url"
              placeholder="https://github.com/owner/repo"
              value={repo}
              required
              disabled={busy}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <div className="pair">
            <label>
              分支、标签或提交
              <input
                value={ref}
                placeholder="默认分支"
                disabled={busy}
                onChange={(e) => version(e.target.value)}
              />
            </label>
            <label>
              项目子目录
              <input
                placeholder="如 samples/count"
                value={dir}
                disabled={busy}
                onChange={(e) => path(e.target.value)}
              />
            </label>
          </div>
          <p>
            仅下载公开仓库的源码 ZIP，最大 20
            MiB。自动跳过隐藏文件。需要可直接运行的 Python 或 JavaScript
            入口，TypeScript 项目请先在本地编译。
          </p>
        </>
      )}
      <p>
        预览不会运行代码。最后点击「上传并部署」才会安装依赖、启动程序并检查工具。请只安装可信项目。
      </p>
      {error && <p className="errorText">{error}</p>}
    </Modal>
  );
}
export function Market() {
  const { db, open, toast } = useHub(),
    [q, set] = useState(""),
    [busy, load] = useState(false);
  const cards = [
    ...templates,
    ...db.items.filter((i) => i.mode === "builtin"),
  ].filter((i) =>
    [i.name, i.ns, i.desc, i.runtime]
      .join(" ")
      .toLowerCase()
      .includes(q.toLowerCase().trim()),
  );
  async function install(t) {
    if (t.mode === "builtin") return open({ type: "detail", item: t });
    load(true);
    try {
      const r = await fetch("/samples/" + t.ns + ".zip");
      if (!r.ok) throw Error("读取模板失败");
      open({
        type: "edit",
        kind: "service",
        mode: "host",
        source: new File([await r.blob()], t.ns + ".zip"),
        preset: t,
      });
    } catch (e) {
      toast(e.message);
    } finally {
      load(false);
    }
  }
  return (
    <>
      <Heading
        title="应用市场"
        sub="从内置连接器和可下载的示例开始，也可以从 GitHub 安装自己的 MCP。"
      >
        <button
          className="btn primary"
          onClick={() => open({ type: "github" })}
        >
          <CloudDownload size={16} />
          GitHub 导入
        </button>
      </Heading>
      <div className="marketTop">
        <input
          type="search"
          aria-label="搜索应用"
          placeholder="搜索名称、用途或运行时"
          value={q}
          onChange={(e) => set(e.target.value)}
        />
        <span>{cards.length} 个应用</span>
      </div>
      <div className="marketGrid">
        {cards.map((t) => (
          <section key={t.id || t.ns} className="panel appTile">
            <div className="actions">
              {t.id ? (
                <Mark item={t} />
              ) : (
                <span className="tileIcon">
                  <FileCode2 size={21} />
                </span>
              )}
              <div>
                <h3>{t.name}</h3>
                <small>
                  {t.runtime ? t.runtime + " · " + t.entry : "内置连接器"}
                </small>
              </div>
            </div>
            <p>{t.desc}</p>
            <div className="actions">
              <button
                disabled={busy}
                className="btn slim"
                onClick={() => install(t)}
              >
                {t.id ? "打开配置" : "使用模板"}
                <ArrowUpRight size={14} />
              </button>
              {!t.id && (
                <a className="link" download href={"/samples/" + t.ns + ".zip"}>
                  下载源码
                </a>
              )}
            </div>
          </section>
        ))}
      </div>
      {!cards.length && (
        <div className="empty">未找到应用，请尝试 GitHub 导入。</div>
      )}
    </>
  );
}
export function ToolFinder() {
  const { db, open } = useHub(),
    [q, set] = useState(""),
    [agent, pick] = useState(""),
    [result, load] = useState(null),
    [error, warn] = useState(""),
    [page, more] = useState(1);
  useEffect(() => {
    let current = true;
    load(null);
    warn("");
    if (agent)
      api("v1/agents/" + agent + "/preview")
        .then((r) => {
          if (current) load({ ...r, agent });
        })
        .catch((e) => {
          if (current) warn(e.message);
        });
    return () => {
      current = false;
    };
  }, [agent, db.rev]);
  const sources = agent
    ? result?.agent === agent
      ? result.mcps
      : []
    : db.items
        .filter((i) => i.kind === "service")
        .map((i) => ({
          mcp: i.ns,
          title: i.name,
          tools: i.defs.map((t) => ({ ...t, name: i.ns + "__" + t.name })),
        }));
  const terms = q.trim().toLowerCase().split(/\s+/);
  const tools = sources
    .flatMap((s) => s.tools.map((t) => ({ ...t, mcp: s.mcp, title: s.title })))
    .filter((t) =>
      terms.every((term) =>
        [
          t.name,
          t.title,
          t.description,
          ...Object.keys(t.inputSchema.properties || {}),
          ...(t.inputSchema.properties?.connection?.enum || []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(term),
      ),
    );
  return (
    <>
      <Heading
        title="工具搜索"
        sub="按工具名、用途或参数查询。选择 Agent 可查看它实际能调用的工具。"
      />
      <div className="marketTop">
        <input
          type="search"
          placeholder="搜索工具，如 memory 或表结构"
          aria-label="搜索工具"
          value={q}
          onChange={(e) => {
            set(e.target.value);
            more(1);
          }}
        />
        <select
          aria-label="按 Agent 筛选"
          value={agent}
          onChange={(e) => {
            pick(e.target.value);
            more(1);
          }}
        >
          <option value="">全部已安装工具</option>
          {db.agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <p className="errorText">{error}</p>
      ) : agent && !result ? (
        <p>正在检查授权…</p>
      ) : (
        <section className="panel toolResults">
          <p>共 {tools.length} 个工具</p>
          {tools.slice(0, page * 25).map((t) => (
            <details key={t.name}>
              <summary>
                <code>{t.name}</code>
                <span>{t.title}</span>
              </summary>
              <p>{t.description}</p>
              <pre>{JSON.stringify(t.inputSchema, null, 2)}</pre>
              <div className="actions">
                <CopyButton value={t.name} caption="复制工具名" />
                <button
                  className="link"
                  onClick={() =>
                    open({
                      type: "detail",
                      item: db.items.find(
                        (i) => i.ns === t.mcp && i.kind === "service",
                      ),
                    })
                  }
                >
                  服务详情
                </button>
              </div>
            </details>
          ))}
          {tools.length > 25 * page && (
            <button className="link" onClick={() => more(page + 1)}>
              加载更多
            </button>
          )}
        </section>
      )}
    </>
  );
}
export function Requirements({ item, change }) {
  const { db } = useHub(),
    [q, set] = useState("");
  const selected = item.dependencies || [];
  const options = db.items
    .filter((i) => i.id !== item.id)
    .flatMap((i) =>
      i.kind === "skill"
        ? [["skill:" + i.ns, "Skill · " + i.name]]
        : i.tools.map((t) => [i.ns + "__" + t, i.name + " · " + t]),
    );
  const all = [
    ...options,
    ...selected
      .filter((v) => !options.some(([id]) => id === v))
      .map((v) => [v, "已移除 · " + v]),
  ];
  return (
    <section className="preset">
      <h3>依赖工具与技能 · {selected.length}</h3>
      <small>
        仅在 Agent 已获全部依赖权限时提供此技能。勾选依赖不会自动授权。
      </small>
      <input
        type="search"
        aria-label="搜索依赖"
        value={q}
        placeholder="搜索工具或 Skill"
        onChange={(e) => set(e.target.value)}
      />
      <div className="presetPreview">
        {all
          .filter((a) => a.join(" ").toLowerCase().includes(q.toLowerCase()))
          .sort((a, b) => +selected.includes(b[0]) - +selected.includes(a[0]))
          .map(([v, label]) => (
            <label className="check" key={v}>
              <input
                type="checkbox"
                checked={selected.includes(v)}
                onChange={(e) =>
                  change(
                    e.target.checked
                      ? [...selected, v]
                      : selected.filter((d) => d !== v),
                  )
                }
              />
              {label}
            </label>
          ))}
      </div>
    </section>
  );
}
