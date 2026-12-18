import { Market, ToolFinder } from "./market";
import { WorkspaceUsers, Nodes, Feishu, Backup } from "./management";
import { Store, Server } from "lucide-react";
import { Insights, Logs, approvalName } from "./insights.jsx";
import { Health, alerts } from "./health.jsx";
import { Activity } from "lucide-react";
import { Approvals, Accounts } from "./operations-ui";
import { api, Login, PasswordSettings } from "./api";
import React, {
  useState,
  useEffect,
  useRef,
  createContext,
  useContext,
} from "react";
import { createRoot } from "react-dom/client";
import {
  ShieldCheck,
  Download,
  LayoutDashboard,
  Blocks,
  Bot,
  ScrollText,
  Settings,
  BookOpen,
  PanelLeft,
  ChevronRight,
  Bell,
  Layers,
  ChevronsUpDown,
  Plus,
  Link2,
  CloudUpload,
  Copy,
  Check,
  Search,
  LayoutGrid,
  List,
  MoreHorizontal,
  Clock3,
  Wrench,
  Box,
  Globe,
  Network,
  ArrowUpRight,
  ArrowRight,
  FileCode2,
  Inbox,
  Trash2,
  Pencil,
  Power,
  Info,
  Workflow,
  Menu,
  X,
} from "lucide-react";
import { Brand, Mark, GatewayArt, SymbolMCP } from "./art";
import {
  statuses,
  names,
  ago,
  stamp,
  clock,
  routesFor,
  isConnector,
} from "./data";
import { downloadAgentSkill, skillName } from "./agent-skill";
import { Dialogs } from "./dialogs";
export const Context = createContext({});
export const useHub = () => useContext(Context);
const navIcons = {
  home: LayoutDashboard,
  market: Store,
  finder: Search,
  nodes: Server,
  approvals: ShieldCheck,
  service: SymbolMCP,
  skill: Blocks,
  agent: Bot,
  health: Activity,
  log: ScrollText,
  settings: Settings,
};
const readHash = () =>
  Object.keys(names).includes(location.hash.slice(1))
    ? location.hash.slice(1)
    : "service";
function App({ initial }) {
  const [db, set] = useState({
      ...initial,
      layout: localStorage.getItem("hub-layout") || "grid",
    }),
    [page, change] = useState(readHash),
    [modal, open] = useState(null),
    [menu, show] = useState(null),
    [msg, notify] = useState(""),
    [small, collapse] = useState(false),
    [mobile, expand] = useState(false),
    [storage, failed] = useState(false);
  const timer = useRef();
  const toast = (s) => {
    notify(s);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => notify(""), 2800);
  };
  useEffect(() => {
    const notice = sessionStorage.getItem("rh-auth-status");
    if (notice) {
      sessionStorage.removeItem("rh-auth-status");
      toast(notice);
    }
  }, []);
  const save = async (path, method = "POST", data, zip) => {
    if (path.layout) {
      localStorage.setItem("hub-layout", path.layout);
      set((d) => ({ ...d, ...path }));
      return;
    }
    try {
      const { updated, secret, review, ...state } = await api(
        "v1/" + path,
        method,
        data,
        db.rev,
        zip,
      );
      set((d) => ({ ...d, ...state }));
      failed(false);
      return { ...state, updated, secret, review };
    } catch (e) {
      toast(e.message);
      throw e;
    }
  };
  useEffect(() => {
    let ready = true;
    const refresh = () => {
      if (!modal && !document.hidden)
        api("v1/state?recent=5")
          .then((x) => {
            if (ready) {
              set((d) => (x.rev >= d.rev ? { ...d, ...x } : d));
              failed(false);
            }
          })
          .catch(() => failed(true));
    };
    const interval = setInterval(refresh, 15000);
    if (!modal) refresh();
    return () => {
      ready = false;
      clearInterval(interval);
    };
  }, [modal, page]);
  const go = (key) => {
    expand(false);
    open(null);
    show(null);
    location.hash = key;
    change(key);
    window.scrollTo(0, 0);
  };
  useEffect(() => {
    function hash() {
      change(readHash());
      open(null);
      expand(false);
      show(null);
      window.scrollTo(0, 0);
    }
    const close = (e) => {
      if (!e.target.closest("[data-menu]")) show(null);
    };
    addEventListener("hashchange", hash);
    document.addEventListener("click", close);
    return () => {
      removeEventListener("hashchange", hash);
      document.removeEventListener("click", close);
    };
  }, []);
  useEffect(() => {
    const key = (e) => {
      if (e.key === "Escape") {
        if (menu) show(null);
        else if (modal) open(null);
        else expand(false);
      }
      if (
        e.key === "/" &&
        !modal &&
        !e.ctrlKey &&
        !e.metaKey &&
        !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)
      ) {
        e.preventDefault();
        document.querySelector("#find")?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [modal, menu]);
  useEffect(() => {
    document.title = names[page] + " · RelayHub";
  }, [page]);
  const services = db.items.filter((i) => i.kind === "service");
  const issues = services.filter((i) => i.status === "error");
  async function toggle(i) {
    const status = i.status === "live" ? "idle" : "live";
    show(null);
    try {
      const r = await save("resources/" + i.id, "POST", { ...i, status });
      open(null);
      toast(
        r.review
          ? "工具定义已更新，请重新授权"
          : status === "live"
            ? "已启用"
            : "已停用",
      );
    } catch {}
  }
  function nav(k) {
    let I = navIcons[k];
    return (
      <button
        key={k}
        className={
          "nav " + ((page === "xhs" ? "service" : page) === k ? "selected" : "")
        }
        title={names[k]}
        onClick={() => go(k)}
      >
        <I size={19} />
        <span>{names[k]}</span>
        {k === "approvals" && db.pending > 0 && (
          <em className="pendingCount">{db.pending}</em>
        )}
      </button>
    );
  }
  const ctx = {
    db,
    save,
    go,
    page,
    modal,
    open,
    menu,
    show,
    toast,
    toggle,
    issues,
    msg,
  };
  return (
    <Context.Provider value={ctx}>
      <div
        className={
          "shell " + (small ? "collapsed " : "") + (mobile ? "mobile" : "")
        }
      >
        {mobile && <div className="scrim" onClick={() => expand(false)} />}
        <aside>
          <button className="logo" onClick={() => go("home")} title="RelayHub">
            <Brand />
          </button>
          <button
            className="workspace"
            onClick={() => open({ type: "workspace" })}
            title={db.workspace}
          >
            <b>
              <Layers size={16} />
            </b>
            <strong>{db.workspace}</strong>
            <ChevronsUpDown size={15} />
          </button>
          <nav>
            <small>工作台</small>
            {["home", "service", "market", "finder", "skill", "agent"].map(nav)}
            <small>管理</small>
            {["approvals", "nodes", "health", "log", "settings"].map(nav)}
          </nav>
          <div className="bottom">
            <a
              className="nav"
              href="architecture.html"
              title="架构设计"
              target="_blank"
              rel="noreferrer"
            >
              <Workflow size={18} />
              <span>架构设计</span>
              <ArrowUpRight size={15} />
            </a>
            <button
              className="profile"
              title="工作区"
              onClick={() => open({ type: "workspace" })}
            >
              <b>{db.auth.username?.[0]?.toUpperCase()}</b>
              <div>
                <strong title={db.auth.username}>{db.auth.username}</strong>
                <small>管理员</small>
              </div>
              <em>自托管</em>
            </button>
          </div>
        </aside>
        <main>
          <header>
            <button
              className="icon fold"
              title="收起或展开侧栏"
              onClick={() => collapse(!small)}
            >
              <PanelLeft size={18} />
            </button>
            <button
              className="icon hamburger"
              title="打开菜单"
              onClick={() => expand(true)}
            >
              <Menu size={20} />
            </button>
            <i />
            <button className="crumb" onClick={() => go("home")}>
              控制台
            </button>
            <ChevronRight className="crumb" size={14} />
            {page === "xhs" && (
              <>
                <button className="crumb" onClick={() => go("service")}>
                  MCP 服务
                </button>
                <ChevronRight className="crumb" size={14} />
              </>
            )}
            <strong>{names[page]}</strong>
            <div className="spacer" />
            <button
              className="online"
              onClick={() => open({ type: "gateway" })}
            >
              <em />
              {storage ? "连接中断" : "网关在线"}
            </button>
            <i />
            <button
              title="使用文档"
              className="docs"
              onClick={() => open({ type: "docs" })}
            >
              <BookOpen size={17} />
              <span>使用文档</span>
            </button>
            <button
              title="通知"
              className="icon bell"
              onClick={() => open({ type: "notice" })}
            >
              <Bell size={18} />
              {alerts(db).length > 0 && <b />}
            </button>
          </header>
          {storage && (
            <div className="warning">连接暂时中断，请检查网络和服务状态。</div>
          )}
          <div className="content" key={page}>
            {page === "market" ? (
              <Market />
            ) : page === "finder" ? (
              <ToolFinder />
            ) : page === "nodes" ? (
              <Nodes />
            ) : page === "service" || page === "skill" ? (
              <Library />
            ) : page === "agent" ? (
              <Agents />
            ) : page === "approvals" ? (
              <Approvals />
            ) : page === "xhs" ? (
              <Accounts />
            ) : page === "health" ? (
              <Health />
            ) : page === "log" ? (
              <Logs />
            ) : page === "settings" ? (
              <Preferences key={db.workspace + db.url} />
            ) : (
              <Overview />
            )}
          </div>
        </main>
      </div>
      {modal && <Dialogs key={modal.type + (modal.item?.id || "")} />}
      {msg && !modal && (
        <div role="status" className="toast">
          <Info size={17} />
          {msg}
        </div>
      )}
    </Context.Provider>
  );
}
export function CopyButton({ value, caption }) {
  const { toast } = useHub(),
    [done, set] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const el = document.createElement("textarea");
      el.value = value;
      (document.querySelector("dialog[open]") || document.body).append(el);
      el.select();
      const ok = document.execCommand("copy");
      el.remove();
      if (!ok) return toast("请选中文本手动复制");
    }
    set(true);
    toast("已复制到剪贴板");
    setTimeout(() => set(false), 1800);
  }
  return (
    <button
      type="button"
      className={caption ? "btn slim" : "icon copy"}
      title="复制"
      onClick={copy}
    >
      {done ? <Check size={16} /> : <Copy size={16} />}
      {caption && <span>{done ? "已复制" : caption}</span>}
    </button>
  );
}
export function Heading({ title, children, sub }) {
  return (
    <div className="heading">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      <div className="actions">{children}</div>
    </div>
  );
}
function Gateway() {
  const { db, open } = useHub();
  return (
    <section className="hero">
      <GatewayArt />
      <div className="heroText">
        <div className="heroTitle">
          <Network size={19} />
          统一 MCP 网关<em>Streamable HTTP</em>
        </div>
        <p>Agent 只需配置一次，即可调用所有已授权的服务。</p>
        <div className="endpoint">
          <div>
            <code>{db.url}</code>
            <CopyButton value={db.url} />
          </div>
          <button onClick={() => open({ type: "guide" })}>
            接入指南 <ArrowUpRight size={15} />
          </button>
        </div>
      </div>
    </section>
  );
}
function serviceState(item, db) {
  if (item.status !== "live" || !isConnector(item)) return item.status;
  const profiles = (db.profiles || []).filter((p) => p.resource === item.id);
  return !profiles.length
    ? "pending"
    : profiles.some((p) => p.enabled)
      ? "live"
      : "idle";
}
export function Status({ item }) {
  const { db } = useHub(),
    state = serviceState(item, db);
  if (state !== item.status)
    return (
      <span className="status idle">
        <i />
        {state === "pending" ? "待配置" : "未启用"}
      </span>
    );
  return (
    <span className={"status " + item.status}>
      <i />
      {item.kind === "skill" && item.status === "live"
        ? "已启用"
        : statuses[item.status]}
    </span>
  );
}
function SearchBox({ q, set, hint }) {
  return (
    <div className="search">
      <Search size={16} />
      <input
        id="find"
        autoComplete="off"
        value={q}
        onChange={(e) => set(e.target.value)}
        placeholder={hint}
      />
      {q ? (
        <button title="清空" className="icon" onClick={() => set("")}>
          <X size={14} />
        </button>
      ) : (
        <kbd>/</kbd>
      )}
    </div>
  );
}
function Library() {
  const { page, open, db, save } = useHub(),
    [q, query] = useState(""),
    [filter, pick] = useState("all");
  const skill = page === "skill",
    items = db.items.filter((i) => i.kind === page);
  const match = items.filter((i) =>
    [
      i.name,
      i.desc,
      i.ns,
      ...(i.tools || []),
      ...(i.defs || []).map((t) => t.description),
    ]
      .join(" ")
      .toLowerCase()
      .includes(q.trim().toLowerCase()),
  );
  const list = match
    .filter((i) => filter === "all" || serviceState(i, db) === filter)
    .sort((a, b) => b.time - a.time);
  const options = skill
    ? { all: "全部", live: "已启用", idle: "已停用" }
    : {
        all: "全部",
        live: "运行中",
        pending: "待配置",
        idle: "已停用",
        error: "异常",
      };
  return (
    <>
      <Heading
        title={names[page]}
        sub={skill ? "集中维护技能说明，供已授权的 Agent 按需读取。" : null}
      >
        <button
          className="btn"
          onClick={() =>
            open({ type: "edit", kind: page, mode: skill ? "text" : "remote" })
          }
        >
          {skill ? <Plus /> : <Link2 />}
          {skill ? "新建 Skill" : "接入远程"}
        </button>
        <button
          className="btn primary"
          onClick={() => open({ type: "edit", kind: page, mode: "host" })}
        >
          <CloudUpload />
          {skill ? "上传 Skill" : "上传 MCP"}
        </button>
      </Heading>
      {!skill && <Gateway />}
      <div className="toolbar">
        <div className="tabs">
          {Object.entries(options).map(([k, v]) => (
            <button key={k} aria-pressed={filter === k} onClick={() => pick(k)}>
              {v}
              <em>
                {k === "all"
                  ? match.length
                  : match.filter((i) => serviceState(i, db) === k).length}
              </em>
            </button>
          ))}
        </div>
        <div className="filters">
          <SearchBox
            q={q}
            set={query}
            hint={skill ? "搜索技能名称或描述" : "搜索服务名称或工具"}
          />
          <div className="switch">
            {[
              ["grid", LayoutGrid, "网格视图"],
              ["list", List, "列表视图"],
            ].map(([k, I, title]) => (
              <button
                key={k}
                title={title}
                aria-pressed={db.layout === k}
                onClick={() => save({ layout: k })}
              >
                <I size={17} />
              </button>
            ))}
          </div>
        </div>
      </div>
      {list.length ? (
        <div className={"library " + db.layout}>
          {list.map((i) => (
            <Card item={i} key={i.id} />
          ))}
        </div>
      ) : (
        <div className="empty">
          <Inbox />
          <h3>{items.length ? "没有匹配结果" : "暂无资源"}</h3>
          {items.length ? (
            <button
              className="link"
              onClick={() => {
                query("");
                pick("all");
              }}
            >
              清除搜索与筛选
            </button>
          ) : (
            <button
              className="link"
              onClick={() => open({ type: "edit", kind: page, mode: "host" })}
            >
              上传第一个{skill ? " Skill" : " MCP 服务"}
            </button>
          )}
        </div>
      )}
    </>
  );
}
function Card({ item: i }) {
  const { menu, show, open, toggle, db } = useHub(),
    profiles = (db.profiles || []).filter((p) => p.resource === i.id),
    skill = i.kind === "skill",
    remote = i.mode === "remote",
    active = menu === i.id;
  function action(type) {
    show(null);
    if (type === "environment" && i.ns === "xhs" && isConnector(i)) {
      location.hash = "xhs";
      return;
    }
    open({ type, item: i });
  }
  return (
    <article className={active ? "raised" : ""}>
      <button
        className="cover"
        title={i.name + " · " + i.desc}
        aria-label={"查看 " + i.name}
        onClick={() => action("detail")}
      />
      <div className="cardHead">
        <Mark item={i} />
        <div className="cardName">
          <h3 title={i.name}>{i.name}</h3>
          <span>v{i.ver}</span>
        </div>
      </div>
      <p>{i.desc}</p>
      <div className="footer">
        {skill ? (
          <span>
            <FileCode2 />
            {i.ns}
          </span>
        ) : (
          <>
            <span>
              <Wrench />
              {i.tools.length} 个工具
            </span>
            <i />
            <span>
              {remote || i.mode === "builtin" ? <Globe /> : <Box />}
              {remote
                ? "远程"
                : i.mode === "builtin"
                  ? "内置"
                  : i.mode === "node"
                    ? "节点"
                    : "托管"}
            </span>
          </>
        )}
        {isConnector(i) ? (
          <button
            className="link openEnv"
            onClick={() =>
              action(
                profiles.length && i.ns !== "xhs" ? "detail" : "environment",
              )
            }
          >
            {i.ns === "xhs"
              ? "管理账号 · " + profiles.length
              : profiles.length
                ? "管理连接 · " + profiles.length
                : "+ 新增连接"}
          </button>
        ) : (
          <span title={"更新于 " + clock(i.time)}>
            <Clock3 />
            {ago(i.time)}
          </span>
        )}
      </div>
      <div className="cardControls" data-menu>
        <Status item={i} />
        <button
          title={i.name + " 更多操作"}
          className="icon"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            e.currentTarget.parentElement.classList.toggle(
              "dropup",
              innerHeight - r.bottom < 180 && r.top > 180,
            );
            show(active ? null : i.id);
          }}
        >
          <MoreHorizontal size={18} />
        </button>
        {active && (
          <div className="popup">
            <button onClick={() => action("detail")}>
              <Info />
              查看详情
            </button>
            {i.mode !== "builtin" && i.mode !== "node" && (
              <button onClick={() => action("edit")}>
                <Pencil />
                编辑
              </button>
            )}
            <button onClick={() => toggle(i)}>
              <Power />
              {i.status === "live"
                ? "停用"
                : i.status === "error"
                  ? "重试连接"
                  : "启用"}
            </button>
            {isConnector(i) ? (
              <button onClick={() => action("environment")}>
                <Plus />
                {i.ns === "xhs" ? "管理账号" : "新增连接"}
              </button>
            ) : (
              <button className="red" onClick={() => action("delete")}>
                <Trash2 />
                删除
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
// 访问时间来自已鉴权请求，调用时间来自工具日志，后台试调不会改变这两项。
function AgentActivity({ agent }) {
  const { expires, lastSeen, lastCall } = agent;
  const token = !expires
    ? "未签发或已撤销"
    : Date.parse(expires) <= Date.now()
      ? "令牌已过期"
      : "令牌有效";
  return (
    <small className="agentActivity">
      <span title={expires ? "到期时间 " + clock(expires) : undefined}>
        {token}
      </span>
      <span title={lastSeen ? clock(lastSeen) : undefined}>
        {lastSeen ? "最近访问 " + ago(Date.parse(lastSeen)) : "暂无访问记录"}
      </span>
      <span title={lastCall ? clock(lastCall.time) : undefined}>
        {lastCall ? (
          <>
            最近调用 {ago(lastCall.time)} · <code>{lastCall.tool}</code> ·{" "}
            <b className={lastCall.failed ? "callFailed" : "callOk"}>
              {lastCall.failed ? "失败" : "成功"}
            </b>
          </>
        ) : (
          "暂无调用记录"
        )}
      </span>
    </small>
  );
}
export function Agents() {
  const { db, open, toast } = useHub();
  return (
    <>
      <Heading
        title="Agent 接入"
        sub="每 15 秒刷新。最近访问包含握手和工具发现，最近调用仅统计网关工具请求。"
      >
        <button className="btn primary" onClick={() => open({ type: "grant" })}>
          <Plus />
          新增 Agent
        </button>
      </Heading>
      <Gateway />
      <h2 className="sectionTitle">
        访问授权 <em>{db.agents.length}</em>
      </h2>
      <section className="panel">
        {db.agents.map((a) => {
          const granted = db.items.filter((i) => a.grants.includes(i.id));
          return (
            <div className="agentRow" key={a.id}>
              <b className="agentIcon">
                <Bot size={22} />
              </b>
              <div className="grow">
                <h3>{a.name}</h3>
                <small>
                  {granted.filter((i) => i.kind === "service").length} 个 MCP
                  服务 · {granted.filter((i) => i.kind === "skill").length} 个
                  Skill · {routesFor(a, db.items, db.profiles).length}{" "}
                  个初始工具{a.lazy ? " · 按需加载" : ""}
                </small>
                <AgentActivity agent={a} />
              </div>
              <div className="actions">
                <button
                  className="btn slim"
                  onClick={() => open({ type: "grant", item: a })}
                >
                  编辑授权
                </button>
                <button
                  className="btn slim"
                  onClick={() => open({ type: "preview", item: a })}
                >
                  权限预览
                </button>
                <button
                  className="btn slim"
                  onClick={() => open({ type: "guide", item: a })}
                >
                  接入配置
                </button>
                <button
                  className="btn slim"
                  title={"下载 $" + skillName(a) + "，不含令牌"}
                  onClick={() => {
                    downloadAgentSkill(a, db.url);
                    toast(
                      "解压到技能目录，用 $" +
                        skillName(a) +
                        " 调用。需先配置接入令牌。",
                    );
                  }}
                >
                  <Download size={15} /> 导出 Skill
                </button>
                <button
                  title="删除 Agent"
                  className="icon"
                  onClick={() => open({ type: "delete", item: a })}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          );
        })}
        {!db.agents.length && (
          <div className="empty">暂无 Agent，请先新增授权。</div>
        )}
      </section>
      <p className="note">
        在接入配置中签发或撤销独立令牌。令牌有效期为 90 天，签发时仅显示一次。
      </p>
    </>
  );
}
function Overview() {
  const { db, go } = useHub();
  const srv = db.items.filter((i) => i.kind === "service"),
    live = srv.filter((i) => serviceState(i, db) === "live");
  return (
    <>
      <Insights />
      <Gateway />
      <div className="metrics">
        {[
          ["MCP 服务", srv.length, "service"],
          ["运行中", live.length, "service"],
          ["Skills", db.items.length - srv.length, "skill"],
          ["Agent", db.agents.length, "agent"],
        ].map(([k, n, p]) => (
          <button key={k} onClick={() => go(p)}>
            <span>
              {k}
              <ArrowUpRight size={15} />
            </span>
            <strong>{n}</strong>
          </button>
        ))}
      </div>
      <div className="sectionTitle">
        <h2>最近调用</h2>
        <button className="link" onClick={() => go("log")}>
          查看全部 <ArrowRight size={15} />
        </button>
      </div>
      <LogTable rows={db.logs.slice(0, 5)} />
    </>
  );
}
export function LogTable({ rows, detailed = false }) {
  const { open } = useHub();
  return (
    <div
      className={"panel tableWrap callTable" + (detailed ? " detailed" : "")}
    >
      <table>
        <thead>
          <tr>
            {[
              "调用时间",
              "Agent",
              ...(detailed ? ["服务 / 环境"] : []),
              "工具名称",
              "状态",
              "耗时",
            ].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr key={l.id} onClick={() => open({ type: "log", item: l })}>
              <td>{clock(l.time)}</td>
              <td>{l.agent}</td>
              {detailed && (
                <td>
                  {l.service || "—"}
                  {l.environment && (
                    <small className="logSub">{l.environment}</small>
                  )}
                </td>
              )}
              <td>
                <button className="link">
                  <code>{l.tool}</code>
                </button>
              </td>
              <td>
                <span className={"status " + (l.error ? "error" : "live")}>
                  <i />
                  {l.error ? "失败" : "成功"}
                </span>
                {approvalName(l) && (
                  <small className="logSub">{approvalName(l)}</small>
                )}
              </td>
              <td>{l.ms} ms</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">没有匹配的调用记录</div>}
    </div>
  );
}
function Preferences() {
  const { db, save, toast } = useHub();
  const url = db.url,
    [ws, name] = useState(db.workspace);
  async function submit(e) {
    e.preventDefault();
    if (!ws.trim()) return toast("请输入工作区名称");
    try {
      await save("settings", "POST", { workspace: ws.trim() });
      toast("设置已保存");
    } catch {}
  }
  return (
    <>
      <Heading title="系统设置" sub="设置将保存到服务端。" />
      {db.auth.owner && <WorkspaceUsers />}
      <Feishu />
      {db.auth.owner && <Backup />}
      <PasswordSettings auth={db.auth} />
      <form className="panel pref" onSubmit={submit}>
        <h2>工作区</h2>
        <label>
          名称
          <input
            required
            maxLength="24"
            value={ws}
            onChange={(e) => name(e.target.value)}
          />
        </label>
        <label>
          统一网关地址
          <input required type="url" value={url} readOnly />
        </label>
        <p>地址由服务器 PUBLIC_URL 配置。</p>
        <button className="btn primary">保存设置</button>
      </form>
      <section className="panel pref">
        <h2>管理会话</h2>
        <p>
          当前会话将于 {clock(db.auth.expires)} 到期。退出登录不会撤销已签发的
          Agent 令牌。
        </p>
        <button
          className="btn red"
          onClick={async () => {
            await api("v1/logout", "POST");
            location.reload();
          }}
        >
          退出登录
        </button>
      </section>
    </>
  );
}
createRoot(document.getElementById("root")).render(
  <Login>{(initial) => <App initial={initial} />}</Login>,
);
