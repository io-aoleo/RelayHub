import { AccessPresets } from "./access-presets";
import { defaultTools, toolsFor } from "./data";
import { networkOf, networkLabel, isV4 } from "./network.ts";
import React, { useState, useEffect, useRef } from "react";
import { Plus, ChevronRight, ShieldCheck, Check } from "lucide-react";
import { api } from "./api";
import { useHub } from "./main";
import { Modal, Buttons } from "./dialogs";
import { Mark } from "./art";
import { isConnector } from "./data";

function NetworkTag({ value }) {
  return <span className={"netTag " + value}>{networkLabel(value)}</span>;
}
const ports = { ssh: 22, mysql: 3306, redis: 6379 };
const envs = (db, i) => (db.profiles || []).filter((p) => p.resource === i.id);
export function Connections({ item }) {
  const { db, open } = useHub(),
    profiles = envs(db, item);
  if (item.ns === "xhs")
    return (
      <button
        className="btn primary"
        type="button"
        onClick={() => {
          open(null);
          location.hash = "xhs";
        }}
      >
        管理账号和扫码登录
      </button>
    );
  const edit = (profile) => open({ type: "environment", item, profile });
  return (
    <section className="envs">
      <div className="envTitle">
        <h3>连接环境 · {profiles.length}</h3>
        <button
          type="button"
          className="btn slim primary"
          onClick={() => edit()}
        >
          <Plus />
          新增连接
        </button>
      </div>
      {profiles.map((p) => (
        <button
          type="button"
          className="envLine"
          key={p.id}
          onClick={() => edit(p)}
        >
          <b>{p.label}</b>
          <code>{p.alias}</code>
          <NetworkTag value={p.network} />
          <span className={"status " + (p.enabled ? "live" : "idle")}>
            <i />
            {p.enabled ? "已启用" : "已停用"}
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
      {!profiles.length && (
        <p className="envEmpty">
          可分别添加开发、测试和生产环境。保存后，在「Agent 接入」中按环境授权。
        </p>
      )}
    </section>
  );
}
export function Environment() {
  const {
    modal: { item: i, profile: p },
    open,
    save,
    toast,
  } = useHub();
  const ssh = i.ns === "ssh",
    redis = i.ns === "redis",
    path = "v1/profiles/" + i.id + "/";
  const [d, set] = useState({
    label: "",
    alias: "",
    host: "",
    port: ports[i.ns],
    enabled: true,
    username: "",
    auth: "password",
    tls: !ssh,
    tlsName: "",
    database: redis ? "0" : "",
    password: "",
    privateKey: "",
    passphrase: "",
    fingerprint: "",
    prefix: "",
  });
  const [loading, load] = useState(!!p),
    [busy, wait] = useState(""),
    [error, warn] = useState(""),
    [status, note] = useState(""),
    [fp, show] = useState("");
  useEffect(() => {
    let ok = true;
    if (p)
      api(path + p.id)
        .then((meta) => {
          if (ok) {
            set((x) => ({ ...x, ...meta }));
            load(false);
          }
        })
        .catch((e) => {
          if (ok) warn(e.message);
        });
    return () => {
      ok = false;
    };
  }, []);
  const feedback = useRef(null);
  useEffect(() => {
    if (status || error) feedback.current?.scrollIntoView({ block: "nearest" });
  }, [error, status]);
  function change(k, val) {
    const reset = ssh && ["host", "port"].includes(k);
    if (reset) show("");
    note("");
    warn("");
    set((x) => ({ ...x, ...(reset ? { fingerprint: "" } : {}), [k]: val }));
  }
  const field = (k, label, placeholder = "", opts = {}) => (
    <label>
      {label}
      <input
        value={d[k]}
        name={"conn-" + k}
        placeholder={placeholder}
        autoComplete={opts.type === "password" ? "new-password" : "off"}
        spellCheck={false}
        onChange={(e) => change(k, e.target.value)}
        {...opts}
      />
    </label>
  );
  const checkbox = (k, label) => (
    <label className="check">
      <input
        type="checkbox"
        checked={d[k]}
        onChange={(e) => change(k, e.target.checked)}
      />
      {label}
    </label>
  );
  const back = () => open({ type: "detail", item: i });
  async function run(action) {
    if (busy || loading) return;
    warn("");
    note("");
    wait(action);
    const data = { ...d, port: Number(d.port) };
    try {
      if (action === "fingerprint") {
        const r = await api("v1/profiles/fingerprint", "POST", {
          host: d.host,
          port: data.port,
        });
        show(r.fingerprint);
      } else if (action === "delete") {
        if (!confirm("删除「" + p.label + "」及其所有 Agent 授权？")) return;
        await save("profiles/" + i.id + "/" + p.id, "DELETE");
        back();
        toast("连接已删除");
      } else {
        if (!d.label.trim() || !/^[a-z][a-z0-9_-]{0,31}$/.test(d.alias))
          throw new Error(
            "请填写环境名称和标识，标识须以小写字母开头，可含数字、下划线或短横线",
          );
        if (!d.host.trim() || !data.port)
          throw new Error("请填写主机地址和端口");
        if (ssh && !d.fingerprint) throw new Error("请先核对并确认服务器指纹");
        const body = { data, id: p?.id };
        if (action === "test") {
          await api(path + "test", "POST", body);
          note("连接测试通过。当前表单的修改需保存后生效。");
        } else {
          const r = await save("profiles/" + i.id + "/save", "POST", body);
          back();
          toast(
            r.review
              ? "连接目标已变更，请重新授权"
              : p
                ? "已保存连接"
                : "已添加连接，请为 Agent 授权",
          );
        }
      }
    } catch (e) {
      warn(
        e.message +
          (network === "private" && /连接失败|操作失败|超时/.test(e.message)
            ? " 请确认 ECS 到目标内网的路由和端口可达。"
            : ""),
      );
    } finally {
      wait("");
    }
  }
  const network = networkOf(d.host.trim());
  const retained = p ? "留空沿用原凭据" : "";
  return (
    <Modal
      wide
      title={i.name + " · " + (p ? "编辑连接" : "新增连接")}
      submit={() => run("save")}
      actions={
        <>
          {p && (
            <button
              type="button"
              className="btn red left"
              disabled={!!busy || loading}
              onClick={() => run("delete")}
            >
              删除
            </button>
          )}
          <button
            className="btn"
            type="button"
            disabled={!!busy}
            onClick={back}
          >
            返回
          </button>
          <button
            className="btn"
            type="button"
            disabled={!!busy || loading}
            onClick={() => run("test")}
          >
            {busy === "test" ? "连接中…" : "测试连接"}
          </button>
          <button className="btn primary" disabled={!!busy || loading}>
            {busy === "save" ? "保存中…" : "保存连接"}
          </button>
        </>
      }
    >
      {!loading && (
        <fieldset disabled={!!busy} className="envForm">
          <div className="pair">
            {field("label", "环境名称", "例如 开发环境", {
              required: true,
              maxLength: 48,
            })}
            {field("alias", "环境标识", "dev", {
              required: true,
              maxLength: 32,
            })}
          </div>
          <div className="pair">
            {field("host", "主机地址", "域名或 IPv4，如 192.168.1.20", {
              required: true,
            })}
            {field("port", "端口", "", {
              type: "number",
              min: 1,
              max: 65535,
              required: true,
            })}
          </div>
          {network === "private" && (
            <div className="netTip">
              <NetworkTag value="private" />
              由网关服务器发起连接，请确认 ECS 已接入目标内网或 VPN。Agent
              只能看到网络类型和已授权的环境信息。
            </div>
          )}
          {!ssh &&
            d.tls &&
            isV4(d.host.trim()) &&
            field("tlsName", "TLS 证书域名", "用于校验证书，仍连接上方 IP", {
              required: true,
            })}
          {ssh && (
            <>
              <div className="envTitle">
                <b>主机指纹</b>
                <button
                  className="link"
                  type="button"
                  disabled={!d.host || !!busy}
                  onClick={() => run("fingerprint")}
                >
                  {busy === "fingerprint" ? "读取中…" : "获取指纹"}
                </button>
              </div>
              {fp ? (
                <div className="fp">
                  <code>{fp}</code>
                  <p>请与服务器管理员提供的 SHA256 指纹核对一致后再确认。</p>
                  <button
                    type="button"
                    className="btn slim"
                    onClick={() => {
                      change("fingerprint", fp);
                      show("");
                    }}
                  >
                    已核对，使用此指纹
                  </button>
                </div>
              ) : d.fingerprint ? (
                <code className="fp">{d.fingerprint}</code>
              ) : (
                <small>获取时仅检查主机公钥，确认后才会发送认证请求。</small>
              )}
            </>
          )}
          {!ssh && (
            <div className="pair">
              {field(
                "database",
                redis ? "逻辑库编号" : "数据库名",
                redis ? "0" : "app",
                { required: true },
              )}
              {redis && field("prefix", "限制键前缀", "例如 app:")}
            </div>
          )}
          <div className="pair">
            {d.auth !== "none" &&
              field(
                "username",
                "用户名",
                redis
                  ? "默认用户可留空"
                  : ssh
                    ? "登录账号"
                    : "按需授予读写权限",
                { required: !redis },
              )}
            <label>
              认证方式
              <select
                value={d.auth}
                name="auth"
                disabled={!ssh && !redis}
                onChange={(e) => change("auth", e.target.value)}
              >
                <option value="password">密码</option>
                {ssh && <option value="key">SSH 私钥</option>}
                {redis && <option value="none">无认证</option>}
              </select>
            </label>
          </div>
          {d.auth === "password" &&
            field("password", "密码", retained, { type: "password" })}
          {d.auth === "key" && (
            <>
              <label>
                SSH 私钥
                <textarea
                  rows={4}
                  className="privateKey"
                  spellCheck={false}
                  autoComplete="off"
                  value={d.privateKey}
                  placeholder={retained || "粘贴专用私钥，包括首尾行"}
                  onChange={(e) => change("privateKey", e.target.value)}
                />
              </label>
              {field("passphrase", "私钥口令", "使用加密私钥时填写", {
                type: "password",
              })}
            </>
          )}
          <div className="envTitle">
            {checkbox("enabled", "启用连接")}
            {!ssh && checkbox("tls", "TLS 证书校验")}
          </div>
          {!ssh && !d.tls && (
            <div className="errorText">
              已关闭 TLS，连接数据可能明文传输。仅在可信专网使用。
            </div>
          )}
          {!ssh && (
            <div className="hint">
              {redis
                ? "写操作支持字符串键，请按需限制前缀。"
                : "修改或删除行需要完整主键和 InnoDB 表。"}{" "}
              数据库账号需有相应权限。在「Agent
              接入」按环境勾选读写工具。写入由管理员逐次批准。
            </div>
          )}
          <p className="envHint">
            <ShieldCheck size={16} />
            {p
              ? "密码和私钥不会回显。修改标识、目标、账号、认证方式或范围需重新填写凭据并重新授权。"
              : "凭据加密保存。Agent 目录只显示获准的环境、网络类型和工具。"}
          </p>
        </fieldset>
      )}
      {error && (
        <div ref={feedback} role="alert" className="errorText">
          {error}
        </div>
      )}
      {status && (
        <div ref={feedback} className="successBox" role="status">
          <Check size={16} />
          {status}
        </div>
      )}
    </Modal>
  );
}

export function Manual() {
  const {
    modal: { item: i },
    open,
    save,
    toast,
  } = useHub();
  const [guide, set] = useState(i.guide || "");
  return (
    <Modal
      title={i.name + " · 使用指南"}
      wide
      actions={<Buttons submit="保存指南" />}
      submit={async () => {
        try {
          const r = await save("resources/" + i.id + "/guide", "POST", {
            guide,
          });
          open({ type: "detail", item: r.items.find((x) => x.id === i.id) });
          toast("已更新使用指南");
        } catch {}
      }}
    >
      <p>
        所有获此服务授权的 Agent 均可通过 hub__get_mcp 读取这份
        Markdown。建议写明适用场景、调用步骤和注意事项。请勿填写凭据或受限的环境信息。
      </p>
      <label>
        使用指南
        <textarea
          rows="10"
          placeholder={i.desc}
          maxLength={12000}
          value={guide}
          onChange={(e) => set(e.target.value)}
        />
      </label>
    </Modal>
  );
}
export function Preview() {
  const {
    modal: { item: a },
  } = useHub();
  const [r, set] = useState(null),
    [error, warn] = useState("");
  useEffect(() => {
    api("v1/agents/" + a.id + "/preview")
      .then(set)
      .catch((e) => warn(e.message));
  }, [a.id]);
  return (
    <Modal title={a.name + " · 权限预览"} wide>
      {error && <p className="errorText">{error}</p>}
      {!r && !error && <p>正在读取权限…</p>}
      {r && (
        <>
          <h3>首次加载 · {r.tools.length} 个工具</h3>
          <p>
            以下是此 Agent 通过 tools/list 获取的清单。
            {a.lazy
              ? "按需模式下，可通过 hub__list_tools 获取参数，再用 hub__call_tool 调用。"
              : "可直接按工具名调用。"}
          </p>
          <div className="toolNames">
            {r.tools.map((t) => (
              <code key={t.name}>{t.name}</code>
            ))}
          </div>
          <h3>可用服务 · {r.mcps.length}</h3>
          {!r.mcps.length && <p>暂无可用服务，请检查授权和连接状态。</p>}
          {r.mcps.map((m) => (
            <div className="scopeBox" key={m.mcp}>
              <b>{m.title}</b>
              <p>{m.description}</p>
              {m.environments?.map((e) => (
                <p key={e.connection}>
                  {e.label} <code>{e.connection}</code>{" "}
                  <NetworkTag value={e.network} /> ·{" "}
                  {e.tools.map((t) => t.split("__")[1]).join("、")}
                </p>
              ))}
              <details>
                <summary>查看指南和工具参数</summary>
                <pre>{m.guide}</pre>
                <pre>{JSON.stringify(m.tools, null, 2)}</pre>
              </details>
            </div>
          ))}
          {r.blocked?.map((x) => (
            <p className="errorText" key={x.name}>
              {x.name} 暂不可用，缺少 {x.missing.join("、")}
            </p>
          ))}
          {r.skills.length > 0 && (
            <p>可读取技能　{r.skills.map((s) => s.title).join("、")}</p>
          )}
        </>
      )}
    </Modal>
  );
}

function toolGroups(item) {
  const dbTools =
    item.mode === "builtin" && ["mysql", "redis"].includes(item.ns);
  const isWrite = (name) =>
    dbTools &&
    [
      "insert_row",
      "update_row",
      "delete_row",
      "set",
      "delete",
      "expire",
      "persist",
    ].includes(name);
  const reads = item.tools.filter((n) => !isWrite(n) && n !== "request_status");
  return { dbTools, reads, isWrite };
}

// 搜索只控制显示范围，回车不能触发外层授权表单的保存。
function GrantSearch({ label, value, change }) {
  return (
    <label className="grantSearch">
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
      />
    </label>
  );
}

// 同一服务的多个环境共用工具定义。列表只显示授权摘要，展开后仍按环境限制可选工具。
function EnvironmentGrants({ item, list, entry, apply }) {
  const [query, search] = useState("");
  const [filter, filterBy] = useState("all");
  const [expanded, expand] = useState(null);
  const [checked, check] = useState([]);
  const { dbTools, reads, isWrite } = toolGroups(item);
  const selected = (p) => entry?.environments?.[p.id] || [];
  const granted = list.filter((p) => selected(p).length).length;
  const visible = list.filter((p) => {
    // 在“未授权”等筛选下逐个勾选工具时，保留编辑行直到用户收起，避免首个勾选使整行消失。
    if (expanded === p.id) return true;
    const tools = selected(p);
    const matches = (p.label + " " + p.alias + " " + networkLabel(p.network))
      .toLowerCase()
      .includes(query.trim().toLowerCase());
    return (
      matches &&
      (filter === "all" ||
        (filter === "yes" && tools.length > 0) ||
        (filter === "no" && !tools.length) ||
        (filter === "write" && tools.some(isWrite)))
    );
  });
  // 批量目标只取当前可见且明确勾选的环境。改变筛选条件时清掉勾选，不改变已编辑的权限。
  const targets = visible.filter((p) => checked.includes(p.id));
  const all = visible.length > 0 && targets.length === visible.length;
  function batch(tools) {
    apply(targets, tools);
    expand(null);
    check([]);
  }
  return (
    <section className="grantList">
      <div className="grantBar">
        <div className="grantFilters">
          <GrantSearch
            label="搜索环境名称、标识或网络"
            value={query}
            change={(q) => {
              search(q);
              expand(null);
              check([]);
            }}
          />
          <select
            aria-label="筛选授权状态"
            value={filter}
            onChange={(e) => {
              filterBy(e.target.value);
              expand(null);
              check([]);
            }}
          >
            <option value="all">全部环境 · {list.length}</option>
            <option value="yes">已授权 · {granted}</option>
            <option value="no">未授权 · {list.length - granted}</option>
            {dbTools && <option value="write">含写入权限</option>}
          </select>
        </div>
        <div className="batchGrants">
          <label className="check">
            <input
              type="checkbox"
              checked={all}
              disabled={!visible.length}
              ref={(node) => {
                if (node) node.indeterminate = targets.length > 0 && !all;
              }}
              onChange={() => check(all ? [] : visible.map((p) => p.id))}
            />
            全选当前 {visible.length} 项
          </label>
          <small>已勾选 {targets.length}</small>
          {dbTools && (
            <button
              className="link"
              type="button"
              disabled={!targets.length}
              onClick={() => batch(reads)}
            >
              设为只读
            </button>
          )}
          <button
            className="link"
            type="button"
            disabled={!targets.length}
            onClick={() => batch([])}
          >
            清除授权
          </button>
        </div>
      </div>
      {!visible.length && <p>没有符合条件的环境，请调整搜索或筛选条件。</p>}
      {visible.map((p) => {
        const allowed = toolsFor(item, p);
        const tools = selected(p);
        const active = expanded === p.id;
        const write = tools.some(isWrite);
        const level = !tools.length
          ? "未授权"
          : tools.length === allowed.tools.length
            ? dbTools
              ? "全部读写"
              : "全部工具"
            : dbTools &&
                tools.length === reads.length &&
                reads.every((n) => tools.includes(n))
              ? "只读"
              : write
                ? "含写入"
                : "自定义";
        return (
          <div key={p.id} className={"grantEnv" + (active ? " expanded" : "")}>
            <div className="grantRow">
              <input
                type="checkbox"
                aria-label={"批量选择 " + p.alias}
                checked={checked.includes(p.id)}
                onChange={(e) =>
                  check(
                    e.target.checked
                      ? [...checked, p.id]
                      : checked.filter((id) => id !== p.id),
                  )
                }
              />
              <button
                type="button"
                aria-expanded={active}
                className="grantToggle"
                onClick={() => expand(active ? null : p.id)}
              >
                <span>
                  <strong>{p.label}</strong>
                  <small>
                    {p.label !== p.alias && p.alias + " · "}
                    {networkLabel(p.network)}
                    {!p.enabled && " · 已停用"}
                  </small>
                </span>
                <span
                  className={
                    "grantLevel" +
                    (write ? " writable" : tools.length ? " allowed" : "")
                  }
                >
                  {level} · {tools.length}/{allowed.tools.length}
                </span>
                <ChevronRight size={15} />
              </button>
            </div>
            {active && (
              <ToolSet
                item={allowed}
                title={p.label}
                selected={tools}
                set={(names) => {
                  check(checked.filter((id) => id !== p.id));
                  apply([p], names);
                }}
              />
            )}
          </div>
        );
      })}
    </section>
  );
}

function ToolSet({ item, selected, set, title, sub }) {
  const { dbTools, reads, isWrite } = toolGroups(item);
  const direct = item.mode === "node" && item.tools.includes("file_write");
  return (
    <div className="toolSet">
      <div className="envTitle">
        <div>
          <b>{title}</b> <small>{sub}</small>
        </div>
        {(dbTools || direct) && (
          <button
            className="link"
            type="button"
            onClick={() => set(direct ? defaultTools(item) : reads)}
          >
            仅读取
          </button>
        )}
        <button
          className="link"
          type="button"
          onClick={() =>
            set(selected.length === item.tools.length ? [] : item.tools)
          }
        >
          {selected.length === item.tools.length
            ? "清空"
            : dbTools
              ? "全部读写"
              : "全选"}
        </button>
      </div>
      {direct && selected.includes("file_write") && (
        <div className="dbAccessNote">
          该 Agent 可在此主机的 relayhub-workspace
          中直接新建和替换文本文件，无需审批。
        </div>
      )}
      {dbTools && selected.some(isWrite) && (
        <div className="dbAccessNote">
          写操作提交后需在「待确认」中批准。
          {!selected.includes("request_status")
            ? "可勾选 request_status 让 Agent 查询审批结果。"
            : ""}
        </div>
      )}
      <div className="optionGrid">
        {item.defs.map((t) => (
          <label key={t.name} className="check option" title={t.description}>
            <input
              type="checkbox"
              checked={selected.includes(t.name)}
              onChange={(e) =>
                set(
                  e.target.checked
                    ? [...selected, t.name]
                    : selected.filter((n) => n !== t.name),
                )
              }
            />
            <span>
              <code>{t.name}</code>
              {isWrite(t.name) && <span className="writeBadge">需批准</span>}
              {direct && t.name === "file_write" && (
                <span className="writeBadge">直接写入</span>
              )}
              <small>{t.description}</small>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
export function Access() {
  const {
    modal: { item: a },
    db,
    open,
    save,
    toast,
  } = useHub();
  const [name, setName] = useState(a?.name || ""),
    [lazy, mode] = useState(!!a?.lazy),
    [error, warn] = useState(""),
    [busy, wait] = useState(false);
  const services = db.items.filter((i) => i.kind === "service"),
    skills = db.items.filter((i) => i.kind === "skill");
  const [access, update] = useState(() =>
    Object.fromEntries(
      db.items
        .filter((i) => a?.grants.includes(i.id))
        .map((i) => [
          i.id,
          a.scope?.[i.id] ||
            (i.kind === "skill" ? {} : { tools: defaultTools(i) }),
        ]),
    ),
  );
  function put(i, value) {
    const copy = { ...access };
    if (value) copy[i.id] = value;
    else delete copy[i.id];
    update(copy);
  }
  const [skillQuery, searchSkills] = useState("");
  const visibleSkills = skills.filter((i) =>
    (i.name + " " + i.ns)
      .toLowerCase()
      .includes(skillQuery.trim().toLowerCase()),
  );
  // 一次性合并选中环境，保留未参与本次编辑的环境，保存时仍使用原有授权接口。
  function select(i, profiles, tools) {
    if (!profiles) return put(i, tools.length ? { tools } : null);
    const environments = { ...access[i.id]?.environments };
    for (const p of profiles) {
      if (tools.length) environments[p.id] = tools;
      else delete environments[p.id];
    }
    put(i, Object.keys(environments).length ? { environments } : null);
  }
  async function submit() {
    if (!name.trim()) return warn("请填写 Agent 名称");
    wait(true);
    try {
      await save("agents" + (a ? "/" + a.id : ""), "POST", {
        name: name.trim(),
        grants: Object.keys(access),
        scope: Object.fromEntries(
          services.filter((i) => access[i.id]).map((i) => [i.id, access[i.id]]),
        ),
        lazy,
      });
      open(null);
      toast("授权已保存");
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      wide
      title={a ? "编辑授权" : "新增 Agent"}
      submit={submit}
      actions={<Buttons submit="保存授权" disabled={busy} />}
    >
      <label>
        Agent 名称
        <input
          value={name}
          placeholder="例如 研发助手"
          maxLength={36}
          required
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={lazy}
          onChange={(e) => mode(e.target.checked)}
        />
        按需加载工具
      </label>
      <p>
        {lazy
          ? "首次只加载目录、调用入口和已授权的技能入口。Agent 通过 hub__list_tools 获取必要的工具定义。"
          : "连接时列出所有已授权工具。适合需要直接选择工具的客户端。"}
      </p>
      <AccessPresets
        agent={a}
        access={access}
        lazy={lazy}
        apply={(draft, value) => {
          update(draft);
          mode(!!value);
          warn("");
        }}
        busy={busy}
        wait={wait}
      />
      <h3 className="grantHeading">
        MCP 服务 · 已授权 {services.filter((i) => access[i.id]).length}/
        {services.length}
      </h3>
      <p>
        展开服务，勾选允许的工具。新环境默认不授权。停用期间保留授权并暂停访问。
      </p>
      {services.map((i) => {
        const list = envs(db, i),
          entry = access[i.id];
        const count =
          entry?.tools?.length ||
          Object.values(entry?.environments || {}).reduce(
            (n, x) => n + x.length,
            0,
          );
        return (
          <details
            key={i.id}
            onToggle={(event) => {
              // 多环境列表展开时将服务标题对齐滚动区顶部，筛选器和前几行可立即操作。
              if (event.currentTarget.open && list.length > 3) {
                event.currentTarget.scrollIntoView({ block: "start" });
              }
            }}
            className={"scopeBox" + (count ? " granted" : "")}
          >
            <summary>
              <Mark item={i} />
              <strong>{i.name}</strong>
              <small>
                {i.status !== "live"
                  ? "已停用"
                  : isConnector(i) && !list.length
                    ? "待配置"
                    : isConnector(i)
                      ? "已授权 " +
                        Object.keys(entry?.environments || {}).length +
                        "/" +
                        list.length +
                        " 个环境"
                      : count
                        ? "已选 " + count + " 项"
                        : "未授权"}
              </small>
              <ChevronRight size={16} />
            </summary>
            <p>{i.desc}</p>
            {isConnector(i) ? (
              list.length ? (
                list.length > 3 ? (
                  <EnvironmentGrants
                    item={i}
                    list={list}
                    entry={entry}
                    apply={(profiles, tools) => select(i, profiles, tools)}
                  />
                ) : (
                  list.map((p) => (
                    <ToolSet
                      item={toolsFor(i, p)}
                      key={p.id}
                      title={p.label}
                      sub={
                        p.alias +
                        " · " +
                        networkLabel(p.network) +
                        (p.enabled ? "" : " · 已停用")
                      }
                      selected={entry?.environments?.[p.id] || []}
                      set={(names) => select(i, [p], names)}
                    />
                  ))
                )
              ) : (
                <p>请先到「MCP 服务」中为 {i.name} 新增连接。</p>
              )
            ) : (
              <ToolSet
                item={i}
                title="允许的工具"
                selected={entry?.tools || []}
                set={(names) => select(i, null, names)}
              />
            )}
          </details>
        );
      })}
      {skills.length > 0 && (
        <section>
          <div className="envTitle">
            <h3>
              Skills · 已授权 {skills.filter((i) => access[i.id]).length}/
              {skills.length}
            </h3>
            <GrantSearch
              label="搜索 Skill 名称或标识"
              value={skillQuery}
              change={searchSkills}
            />
          </div>
          {!visibleSkills.length && <p>没有匹配的 Skill。</p>}
          <div className="optionGrid">
            {visibleSkills.map((i) => (
              <label className="check option" key={i.id}>
                <input
                  type="checkbox"
                  checked={!!access[i.id]}
                  onChange={(e) => put(i, e.target.checked ? {} : null)}
                />
                {i.name}
                {i.status !== "live" ? " · 已停用" : ""}
              </label>
            ))}
          </div>
        </section>
      )}
      {error && <div className="errorText">{error}</div>}
    </Modal>
  );
}
export function Assign() {
  const {
    db,
    modal: { item: i },
    open,
    go,
  } = useHub();
  return (
    <Modal title={"管理授权 · " + i.name}>
      <p>选择一个 Agent，编辑其可访问的环境、工具和技能。</p>
      {db.agents.map((a) => (
        <button
          className="envLine"
          type="button"
          key={a.id}
          onClick={() => open({ type: "grant", item: a })}
        >
          <b>{a.name}</b>
          <small>{a.grants.includes(i.id) ? "已授权" : "未授权"}</small>
          <ChevronRight size={16} />
        </button>
      ))}
      <button type="button" className="link" onClick={() => go("agent")}>
        前往 Agent 接入 →
      </button>
    </Modal>
  );
}
