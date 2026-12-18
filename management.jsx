import React, { useState, useEffect } from "react";
import {
  Users,
  ArrowRight,
  Server,
  Plus,
  CalendarClock,
  Bell,
  ShieldCheck,
} from "lucide-react";
import { useHub, Heading, CopyButton } from "./main";
import { Modal, Buttons } from "./dialogs";
import { clock, ago } from "./data";
import { api } from "./api";

export function WorkspaceUsers() {
  const { open, toast, db } = useHub(),
    [users, set] = useState(null),
    [busy, wait] = useState(false);
  useEffect(() => {
    api("v1/workspaces")
      .then(set)
      .catch((e) => toast(e.message));
  }, []);
  async function toggle(u) {
    if (
      u.enabled &&
      !confirm(
        "停用后将退出该用户的所有会话，暂停其工作区访问和节点接入。保留数据，继续？",
      )
    )
      return;
    wait(true);
    try {
      set(await api("v1/workspaces/" + u.id, "POST", { enabled: !u.enabled }));
    } catch (e) {
      toast(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <section className="panel pref adminPanel">
      <div className="panelTitle">
        <h2>
          <Users />
          用户与工作区
        </h2>
        <button
          className="btn slim"
          onClick={() => open({ type: "new-user", onCreate: set })}
        >
          <Plus />
          新增用户
        </button>
      </div>
      <p>
        每个账号独立管理服务、Agent、凭据和节点。此处只能创建账号和控制访问，无法切换到他人的控制台。
      </p>
      <div className="member">
        <b>{db.auth.username}</b>
        <small>当前账号 · 实例管理员</small>
      </div>
      {users?.map((u) => (
        <div className="member" key={u.id}>
          <b>{u.username}</b>
          <small>{u.enabled ? "正常" : "已停用"}</small>
          <button disabled={busy} className="link" onClick={() => toggle(u)}>
            {u.enabled ? "停用" : "启用"}
          </button>
        </div>
      ))}
    </section>
  );
}

export function AddUser() {
  const { open, toast, modal } = useHub(),
    [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [name, set] = useState(""),
    [password, pass] = useState("");
  async function submit() {
    wait(true);
    try {
      modal.onCreate(
        await api("v1/workspaces", "POST", { username: name, password }),
      );
      open(null);
      toast("独立工作区已创建");
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title="新增用户"
      submit={submit}
      actions={<Buttons disabled={busy} submit="创建工作区" />}
    >
      <label>
        新账号
        <input
          value={name}
          required
          autoComplete="off"
          onChange={(e) => set(e.target.value)}
          placeholder="3 至 32 位字母、数字、点、下划线或短横线"
        />
      </label>
      <label>
        初始密码
        <input
          type="password"
          value={password}
          required
          minLength={12}
          maxLength={256}
          autoComplete="new-password"
          onChange={(e) => pass(e.target.value)}
          placeholder="至少 12 个字符"
        />
      </label>
      <p>
        请通过安全渠道交付，并提醒用户首次登录后修改密码。新用户从空工作区开始，不继承你的连接和令牌。
      </p>
      {error && <p className="errorText">{error}</p>}
    </Modal>
  );
}

export function Feishu() {
  const { db, save, toast } = useHub(),
    [webhook, set] = useState(""),
    [key, sign] = useState(""),
    [busy, wait] = useState(false);
  async function submit(enabled) {
    wait(true);
    try {
      await save("feishu", "POST", { webhook: webhook.trim(), key, enabled });
      set("");
      sign("");
      toast(enabled ? "已开启审批通知" : "已关闭并移除通知凭据");
    } catch {
    } finally {
      wait(false);
    }
  }
  return (
    <section className="panel pref adminPanel">
      <div className="panelTitle">
        <h2>
          <Bell />
          飞书审批通知
        </h2>
        <small>{db.feishu ? "已启用" : "未启用"}</small>
      </div>
      <p>
        新申请只发送编号和控制台链接。审批仍需登录。仅支持飞书自定义群机器人，地址和签名密钥加密保存。
      </p>
      {db.feishu?.last_attempt && (
        <small>
          最近推送 {clock(db.feishu.last_attempt)} ·{" "}
          {db.feishu.delivered ? "成功" : "失败，请检查机器人设置"}
        </small>
      )}
      <label>
        Webhook 地址
        <input
          type="password"
          autoComplete="new-password"
          value={webhook}
          placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/…"
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <label>
        签名密钥（可选）
        <input
          type="password"
          autoComplete="new-password"
          value={key}
          placeholder="机器人已开启签名校验时填写"
          onChange={(e) => sign(e.target.value)}
        />
      </label>
      <div className="actions">
        <button
          className="btn primary"
          disabled={busy || !webhook.trim()}
          onClick={() => submit(true)}
        >
          {db.feishu ? "替换配置" : "开启通知"}
        </button>
        {db.feishu && (
          <button
            className="btn red"
            disabled={busy}
            onClick={() => {
              if (confirm("关闭通知并清除机器人凭据？")) submit(false);
            }}
          >
            关闭并移除
          </button>
        )}
      </div>
    </section>
  );
}

export function Backup() {
  const { toast } = useHub(),
    [state, set] = useState(null),
    [plan, draft] = useState(null),
    [busy, wait] = useState(false);
  useEffect(() => {
    let current = true;
    const refresh = () =>
      api("v1/backup")
        .then((x) => {
          if (current) {
            set(x);
            draft((prev) => prev || x);
          }
        })
        .catch((e) => toast(e.message));
    refresh();
    const t = setInterval(refresh, 30000);
    return () => {
      current = false;
      clearInterval(t);
    };
  }, []);
  async function submit(run) {
    wait(true);
    try {
      const result = await api(
        "v1/backup",
        "POST",
        run
          ? { run: true }
          : { hour: plan.hour, keep: plan.keep, enabled: plan.enabled },
      );
      set(result);
      if (!run) draft(result);
      toast(run ? "已排队，等待宿主机执行" : "计划已保存");
    } catch (e) {
      toast(e.message);
    } finally {
      wait(false);
    }
  }
  if (!state || !plan) return null;
  return (
    <section className="panel pref adminPanel">
      <div className="panelTitle">
        <h2>
          <CalendarClock />
          整机应用备份
        </h2>
        <small>
          {state.running
            ? "执行中"
            : state.requested
              ? "已排队"
              : state.enabled
                ? "每天执行"
                : "定时关闭"}
        </small>
      </div>
      <p>
        覆盖所有工作区的 PostgreSQL 数据和托管包，存放在服务器 backups/automatic
        下。请另行保存配置与加密密钥。恢复需要在服务器执行命令。
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={plan.enabled}
          onChange={(e) => draft({ ...plan, enabled: e.target.checked })}
        />
        开启每日备份
      </label>
      <div className="pair">
        <label>
          执行时间（UTC）
          <select
            value={plan.hour}
            onChange={(e) => draft({ ...plan, hour: +e.target.value })}
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </label>
        <label>
          保留份数
          <input
            type="number"
            min={1}
            max={90}
            value={plan.keep}
            onChange={(e) => draft({ ...plan, keep: +e.target.value })}
          />
        </label>
      </div>
      <small>
        宿主机定时器约每 5
        分钟检查一次。每次成功备份后会按已保存的份数清理旧包。
      </small>
      {state.attempt && (
        <small className="wrapCode">
          最近尝试 {clock(state.attempt)} ·{" "}
          {state.running
            ? "进行中"
            : state.success
              ? state.filename
              : "失败，请查看定时器日志"}
        </small>
      )}
      <div className="actions">
        <button
          className="btn primary"
          disabled={busy || plan.keep < 1 || plan.keep > 90}
          onClick={() => submit(false)}
        >
          保存计划
        </button>
        <button
          className="btn"
          disabled={busy || state.running || state.requested}
          onClick={() => submit(true)}
        >
          备份一次
        </button>
      </div>
    </section>
  );
}

export function CreateNode() {
  const { save, open, db } = useHub(),
    [name, set] = useState(""),
    [secret, show] = useState(""),
    [busy, wait] = useState(false);
  async function submit() {
    if (secret) return open(null);
    wait(true);
    try {
      const r = await save("nodes", "POST", { name });
      show(r.secret);
    } catch {
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title="新增内网节点"
      submit={submit}
      actions={
        secret ? (
          <button className="btn primary">已妥善保存</button>
        ) : (
          <Buttons disabled={busy} submit="创建节点" />
        )
      }
    >
      {!secret ? (
        <label>
          节点名称
          <input
            value={name}
            required
            maxLength={40}
            placeholder="例如 办公网络节点"
            onChange={(e) => set(e.target.value)}
          />
        </label>
      ) : (
        <>
          <p>
            在内网机器将网关地址写入节点配置，令牌存入
            RELAYHUB_NODE_TOKEN。令牌仅显示一次，请勿发到聊天或提交到仓库。
          </p>
          <code className="wrapCode">{db.url}</code>
          <div className="code">
            <CopyButton value={secret} />
            <pre className="secret">{secret}</pre>
          </div>
          <pre>node worker.ts /etc/relayhub/node.json</pre>
        </>
      )}
    </Modal>
  );
}

function Offer({ node, offer, online }) {
  const { db, save, toast, open } = useHub(),
    [ns, set] = useState(offer.alias.replaceAll("_", "-").slice(0, 24)),
    [busy, wait] = useState(false);
  const item = db.items.find(
    (i) => i.nodeId === node.id && i.offer.alias === offer.alias,
  );
  const stale =
    item &&
    (item.offer.revision !== offer.revision ||
      item.offer.tools.join() !== offer.tools.join());
  async function publish() {
    wait(true);
    try {
      await save("nodes/" + node.id + "/publish", "POST", { offer, ns });
      toast("已发布，请在 Agent 接入中单独授权");
    } catch {
    } finally {
      wait(false);
    }
  }
  return (
    <div className="offer">
      <div>
        <strong>{offer.label}</strong> · {offer.kind} · {offer.alias}
        <small>{offer.tools.join("、")}</small>
        {offer.tools.includes("file_write") && (
          <small className="errorText">
            授权 file_write 后可直接写入专用目录，无需审批。
          </small>
        )}
      </div>
      {item ? (
        <button className="link" onClick={() => open({ type: "detail", item })}>
          {stale ? "连接已变更，请移除旧服务" : "查看已发布服务"}
          <ArrowRight size={14} />
        </button>
      ) : (
        <div className="actions">
          <input
            aria-label="节点服务标识"
            maxLength={24}
            value={ns}
            onChange={(e) => set(e.target.value)}
          />
          <button
            className="btn slim"
            disabled={!online || busy || !ns.trim()}
            onClick={publish}
          >
            发布服务
          </button>
        </div>
      )}
    </div>
  );
}
export function Nodes() {
  const { db, save, open } = useHub();
  return (
    <>
      <Heading
        title="内网节点"
        sub="由内网机器主动连接网关，凭据留在本机。先发布连接，再给 Agent 分配工具。"
      >
        <button
          className="btn primary"
          onClick={() => open({ type: "new-node" })}
        >
          <Plus />
          新增节点
        </button>
      </Heading>
      <div className="panel pref adminPanel">
        <h2>
          <ShieldCheck />
          接入步骤
        </h2>
        <p>
          在内网机安装 Node.js 24 和项目依赖，配置允许使用的 MySQL、Redis 或 SSH
          连接。SSH
          文件读写仅限专用目录。节点上线后核对工具并填写服务标识，变更目标需重新发布。
        </p>
        <a
          href="https://github.com/io-aoleo/RelayHub/blob/main/NODES.md"
          target="_blank"
          rel="noreferrer"
          className="link"
        >
          查看节点部署指南 <ArrowRight size={14} />
        </a>
      </div>
      {db.nodes.map((n) => {
        const online = n.seen && Date.now() - new Date(n.seen) < 45000;
        return (
          <section className="panel pref adminPanel" key={n.id}>
            <div className="panelTitle">
              <h2>
                <Server />
                {n.name}
              </h2>
              <span className={"status " + (online ? "live" : "idle")}>
                <i />
                {online ? "在线" : n.seen ? "离线" : "等待连接"}
              </span>
              <button
                className="link"
                onClick={async () => {
                  if (confirm("移除节点并撤销令牌？"))
                    try {
                      await save("nodes/" + n.id, "DELETE");
                    } catch {}
                }}
              >
                移除
              </button>
            </div>
            <small>
              最近心跳 {n.seen ? ago(+new Date(n.seen)) : "暂无"} ·{" "}
              {n.offers.length} 个连接
            </small>
            {n.offers.map((o) => (
              <Offer key={o.alias} node={n} offer={o} online={online} />
            ))}
          </section>
        );
      })}
    </>
  );
}
