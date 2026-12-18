import React, { useState, useEffect } from "react";
import {
  ShieldCheck,
  ChevronRight,
  RefreshCw,
  Plus,
  QrCode,
  BookHeart,
  Clock3,
  ArrowRight,
} from "lucide-react";
import { useHub } from "./main";
import { api } from "./api";
import { clock } from "./data";
import { Modal } from "./dialogs";
const states = {
  pending: "待确认",
  running: "执行中",
  succeeded: "已完成",
  failed: "未完成",
  expired: "已过期",
  rejected: "已拒绝",
  unknown: "待核查",
};
const dbTitles = {
  insert_row: "MySQL 新增一行",
  update_row: "MySQL 修改一行",
  delete_row: "MySQL 删除一行",
  set: "Redis 写入字符串",
  delete: "Redis 删除键",
  expire: "Redis 设置有效期",
  persist: "Redis 移除有效期",
};
const titles = {
  ...dbTitles,
  docker_control: "容器管理",
  service_restart: "重启服务",
  project_deploy: "部署项目",
  file_write: "写入文件",
  add_account: "添加小红书账号",
};
const hints = {
  insert_row:
    "仅插入这一行。主键或唯一键冲突时终止，未指定的列使用数据库默认值。",
  update_row:
    "仅修改主键匹配的一行。请核对原值和新值，原记录发生变化时将终止。",
  delete_row:
    "将删除主键匹配的一行。请核对主键，表上的级联操作和触发器也可能生效。",
  set: "确认键名、字符串内容和过期时间。已有键会被覆盖。",
  delete: "该键及其存储的值将被删除。",
  expire: "从执行时开始计时。到期后 Redis 将移除此键。",
  persist: "移除过期时间，使该键永久保留。",
  docker_control: "该操作会改变容器运行状态，停止和重启会中断服务。",
  service_restart: "重启所选 Compose 服务，可能短暂中断访问。",
  project_deploy:
    "按服务器已有 Compose 配置和本地镜像部署，可能重建已变化的容器。",
  file_write: "只操作该主机的 relayhub-workspace。已有同名文件将被替换。",
  add_account:
    "在指定主机新建独立登录环境。请在「MCP 服务 → 小红书 → 管理账号」扫码后按需授权。",
};
function Heading({ title, text, children }) {
  return (
    <div className="heading">
      <div>
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      <div className="actions">{children}</div>
    </div>
  );
}
export function Approvals() {
  const { open, toast } = useHub();
  const [list, set] = useState([]),
    [problem, warn] = useState(""),
    [loading, busy] = useState(true);
  async function refresh() {
    try {
      set(await api("v1/requests"));
      warn("");
    } catch (e) {
      warn(e.message);
    } finally {
      busy(false);
    }
  }
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 8000);
    window.addEventListener("relay-refresh", refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener("relay-refresh", refresh);
    };
  }, []);
  const pending = list.filter((r) => r.state === "pending");
  return (
    <>
      <Heading
        title="待确认"
        text="变更请求保留 10 分钟。只有你批准后才会执行。"
      >
        <button className="btn" onClick={refresh}>
          <RefreshCw />
          刷新
        </button>
      </Heading>
      {problem && <p className="errorText">{problem}</p>}
      <section className="panel reviewPanel">
        {!pending.length && (
          <div className="empty">
            <ShieldCheck size={30} />
            {loading ? "正在读取…" : "没有待确认的操作"}
          </div>
        )}
        {pending.map((r) => (
          <button
            key={r.id}
            className="reviewRow"
            onClick={() => open({ type: "review", item: r })}
          >
            <span className="taskIcon">
              <Clock3 size={20} />
            </span>
            <div className="grow">
              <b>
                {titles[r.tool]} · {r.alias}
              </b>
              <small>
                {r.agent}　{clock(r.created)} 提交
              </small>
            </div>
            <small>到期 {clock(r.expires).slice(-8)}</small>
            <span className="link">
              核对变更 <ChevronRight size={15} />
            </span>
          </button>
        ))}
      </section>
      <h2 className="sectionTitle">处理记录</h2>
      <section className="panel reviewPanel">
        {!list.some((r) => r.state !== "pending") && (
          <div className="empty">还没有处理记录</div>
        )}
        {list
          .filter((r) => r.state !== "pending")
          .map((r) => (
            <div key={r.id} className="reviewRow">
              <div className="grow">
                <b>
                  {titles[r.tool]} · {r.alias}
                </b>
                <small>
                  {r.agent}　{clock(r.created)}　{r.id.slice(0, 8)}
                </small>
                {r.message && <small>{r.message}</small>}
              </div>
              <span
                className={
                  "status " +
                  (r.state === "succeeded"
                    ? "live"
                    : r.state === "failed"
                      ? "error"
                      : "idle")
                }
              >
                {states[r.state]}
              </span>
            </div>
          ))}
      </section>
    </>
  );
}
export function Review() {
  const {
    modal: { item: r },
    open,
    toast,
  } = useHub();
  const [plan, set] = useState(null),
    [busy, wait] = useState(false),
    [error, warn] = useState("");
  useEffect(() => {
    api("v1/requests/" + r.id)
      .then((d) => set(d.plan))
      .catch((e) => warn(e.message));
  }, [r.id]);
  const names = {
    database: "数据库",
    key: "键名",
    expiry: "当前到期时间",
    afterExpiry: "变更后有效期",
    where: "完整主键",
    table: "数据表",
    project: "项目",
    service: "服务",
    container: "容器",
    action: "变更",
    state: "当前状态",
    file: "工作区文件",
    containers: "影响容器",
    label: "账号名称",
    alias: "账号标识",
    revision: "配置摘要",
    id: "容器 ID",
  };
  async function decide(choice) {
    if (busy) return;
    wait(true);
    try {
      const res = await api("v1/requests/" + r.id + "/" + choice, "POST", {});
      open(null);
      toast(res.message || states[res.state]);
      window.dispatchEvent(new Event("relay-refresh"));
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title={titles[r.tool] + " · " + r.alias}
      wide
      actions={
        <>
          <button
            className="btn red left"
            type="button"
            onClick={() => decide("reject")}
            disabled={busy}
          >
            拒绝
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={busy || !plan || !!error}
            onClick={() => decide("approve")}
          >
            {busy ? "处理中…" : "批准并执行"}
          </button>
        </>
      }
    >
      <p>
        {r.agent} 提交，{clock(r.expires)} 前有效
      </p>
      <div className="hint">{hints[r.tool]}</div>
      {plan && (
        <>
          <dl>
            {Object.entries(plan)
              .filter(([k]) => k !== "before" && k !== "after")
              .map(([k, v]) => (
                <React.Fragment key={k}>
                  <dt>{names[k] || k}</dt>
                  <dd className="planField">
                    {k === "where" ? (
                      <code>{JSON.stringify(v)}</code>
                    ) : k === "key" ? (
                      <code>{JSON.stringify(v)}</code>
                    ) : k === "expiry" && /^\d{4}-/.test(v) ? (
                      clock(v)
                    ) : Array.isArray(v) ? (
                      v.join("、")
                    ) : (
                      String(v)
                    )}
                  </dd>
                </React.Fragment>
              ))}
          </dl>
          {dbTitles[r.tool] && (
            <>
              {Object.hasOwn(plan, "before") && (
                <>
                  <h3>当前值</h3>
                  <pre>{JSON.stringify(plan.before, null, 2)}</pre>
                </>
              )}
              {Object.hasOwn(plan, "after") && (
                <>
                  <h3>拟写入的值</h3>
                  <pre>{JSON.stringify(plan.after, null, 2)}</pre>
                </>
              )}
              {["delete_row", "delete"].includes(r.tool) && (
                <p className="errorText">删除操作无法通过管理页撤销。</p>
              )}
            </>
          )}
          {r.tool === "file_write" && (
            <>
              <h3>原内容</h3>
              <pre>{plan.before ?? "新文件"}</pre>
              <h3>写入后</h3>
              <pre>{plan.after || "（空文件）"}</pre>
            </>
          )}
        </>
      )}
      {error && <div className="errorText">{error}</div>}
    </Modal>
  );
}
export function Accounts() {
  const { db, open, go } = useHub(),
    i = db.items.find((i) => i.ns === "xhs" && i.mode === "builtin"),
    rows = (db.profiles || []).filter((p) => p.resource === i?.id);
  return (
    <>
      <Heading
        title="小红书账号"
        text="此服务使用浏览器自动操作网页，可能触发平台提醒或账号限制。"
      >
        <button className="btn" onClick={() => go("service")}>
          返回 MCP 服务
        </button>
        <button
          className="btn primary"
          disabled={i?.status !== "live"}
          onClick={() => open({ type: "red-account" })}
        >
          <Plus />
          新增账号
        </button>
      </Heading>
      <section className="panel reviewPanel">
        {i?.status !== "live" && (
          <div className="hint">
            小红书已暂停。账号配置已保留，当前不允许通过网关登录或调用。
          </div>
        )}
        {!rows.length && (
          <div className="empty">暂无账号，请先新增一个账号。</div>
        )}
        {rows.map((p) => (
          <div className="reviewRow" key={p.id}>
            <span className="mark xhs">
              <BookHeart size={23} />
            </span>
            <div className="grow">
              <b>{p.label}</b>
              <small>
                {p.alias} · 已授权{" "}
                {
                  db.agents.filter(
                    (a) => a.scope?.[p.resource]?.environments?.[p.id],
                  ).length
                }{" "}
                个 Agent
              </small>
            </div>
            <button
              className="btn slim"
              disabled={i?.status !== "live"}
              onClick={() => open({ type: "red-account", item: p })}
            >
              <QrCode />
              登录管理
            </button>
          </div>
        ))}
      </section>
      <p className="note">请勿在聊天中发送 Cookie、验证码或二维码。</p>
      <button className="link" onClick={() => go("agent")}>
        管理 Agent 授权 <ArrowRight size={14} />
      </button>
    </>
  );
}
export function RedAccount() {
  const {
    modal: { item },
    open,
    toast,
  } = useHub();
  const [alias, set] = useState(""),
    [label, name] = useState(""),
    [busy, spin] = useState(""),
    [err, warn] = useState(""),
    [result, show] = useState(null);
  async function run(action) {
    if (busy) return;
    if (
      action === "retire" &&
      !confirm("确认停用并删除这个账号的独立容器，撤销它的所有授权？")
    )
      return;
    spin(action);
    warn("");
    try {
      if (!item) {
        const r = await api("v1/xhs", "POST", { alias, label });
        open({ type: "red-account", item: { id: r.id, alias, label } });
        return;
      }
      const data = await api("v1/xhs/" + item.id + "/" + action, "POST", {});
      if (action === "retire") {
        open(null);
        toast("已撤销账号授权");
        return;
      }
      show(data);
    } catch (e) {
      warn(e.message);
    } finally {
      spin("");
    }
  }
  return (
    <Modal
      title={item ? "账号登录 · " + item.label : "新增小红书账号"}
      submit={!item ? () => run("create") : undefined}
      actions={
        item ? (
          <>
            <button
              className="btn red left"
              type="button"
              disabled={!!busy}
              onClick={() => run("retire")}
            >
              删除账号
            </button>
            <button
              className="btn"
              type="button"
              disabled={!!busy}
              onClick={() => run("check_login")}
            >
              检查登录
            </button>
            <button
              type="button"
              disabled={!!busy}
              className="btn primary"
              onClick={() => run("qrcode")}
            >
              获取二维码
            </button>
          </>
        ) : (
          <button className="btn primary" disabled={!!busy}>
            创建并继续
          </button>
        )
      }
    >
      {item ? (
        <>
          <p>
            账号标识　<code>{item.alias}</code>
          </p>
          <div className="qrArea">
            {busy ? (
              <p>正在连接小红书…</p>
            ) : result?.loggedIn ? (
              <b>账号已登录</b>
            ) : result?.image ? (
              <img alt="小红书登录二维码" src={result.image} />
            ) : (
              <>
                <QrCode size={46} />
                <p>{result ? "暂未登录" : "获取二维码后，用小红书 App 扫码"}</p>
              </>
            )}
          </div>
          <p>
            扫码确认后点击「检查登录」。若二维码已失效，请重新获取。请勿把二维码发给他人。
          </p>
        </>
      ) : (
        <>
          <label>
            账号名称
            <input
              required
              maxLength="36"
              value={label}
              onChange={(e) => name(e.target.value)}
              placeholder="例如 工作账号"
            />
          </label>
          <label>
            账号标识
            <input
              required
              pattern="[a-z][a-z0-9_\-]{0,31}"
              value={alias}
              onChange={(e) => set(e.target.value)}
              placeholder="work"
            />
          </label>
          <p>
            用小写字母开头，可包含数字、下划线和短横线。新账号不会自动授权给
            Agent。
          </p>
        </>
      )}
      {err && <div className="errorText">{err}</div>}
    </Modal>
  );
}
