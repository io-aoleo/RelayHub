import React, { useState } from "react";
import { Activity, Settings2, AlertTriangle, ChevronRight } from "lucide-react";
import { isConnector, clock, ago } from "./data";
import { Mark } from "./art";
import { Modal, Buttons } from "./dialogs";
import { useHub, Heading } from "./main";

function targets(db) {
  const records = new Map(db.checks.map((c) => [c.target, c]));
  return db.items
    .filter((i) => i.kind === "service")
    .flatMap((item) => {
      const list = isConnector(item)
        ? db.profiles.filter((p) => p.resource === item.id)
        : [];
      const unsupported = item.mode === "builtin" && item.ns === "xhs";
      return (list.length && !unsupported ? list : [null]).map((profile) => {
        const id = profile?.id || item.id,
          c = records.get(id);
        const reason = unsupported
          ? "请在账号页检查登录状态"
          : item.status !== "live"
            ? "服务未启用"
            : profile && !profile.enabled
              ? "连接已停用"
              : isConnector(item) && !profile
                ? "请先添加连接"
                : "";
        return {
          id,
          item,
          c,
          profile,
          reason,
          alert: !reason && c?.failures >= c?.threshold,
          name: item.name + (profile ? " · " + profile.alias : ""),
          target: { resource: item.id, profile: profile?.id },
        };
      });
    });
}
export function alerts(db) {
  const result = targets(db)
    .filter((x) => x.alert)
    .map((x) => ({
      id: x.id,
      title: x.name + " 连续 " + x.c.failures + " 次检查失败",
      page: "health",
    }));
  for (const i of db.items.filter((i) => i.status === "error"))
    result.push({
      id: i.id,
      title: i.name + " 服务异常，请复核工具清单",
      item: i,
    });
  if (db.pending)
    result.push({
      id: "pending",
      title: db.pending + " 项操作等待确认",
      page: "approvals",
    });
  for (const a of db.agents) {
    const days = Math.ceil((new Date(a.expires) - Date.now()) / 86400000);
    if (a.expires && days <= 7)
      result.push({
        id: a.id,
        title:
          a.name +
          " 的令牌" +
          (days <= 0 ? "已过期" : "将在 " + days + " 天内过期"),
        page: "agent",
      });
  }
  return result;
}
export function Notices({ compact = false }) {
  const { db, go, open } = useHub(),
    all = alerts(db);
  if (!all.length) return compact ? null : <p>暂无异常通知。</p>;
  return (
    <div className={compact ? "alertStrip" : "checkNotices"}>
      {(compact ? all.slice(0, 2) : all).map((x) => (
        <button
          type="button"
          className="notice"
          key={x.id}
          onClick={() =>
            x.page ? go(x.page) : open({ type: "detail", item: x.item })
          }
        >
          <AlertTriangle size={16} />
          {x.title}
          <ChevronRight size={15} />
        </button>
      ))}
      {compact && all.length > 2 && (
        <button className="link" onClick={() => open({ type: "notice" })}>
          全部 {all.length} 项
        </button>
      )}
    </div>
  );
}
export function CheckOptions() {
  const {
      modal: { item: x },
      save,
      open,
      toast,
    } = useHub(),
    [minutes, schedule] = useState(x.c?.minutes || 0),
    [threshold, set] = useState(x.c?.threshold || 2),
    [busy, wait] = useState(false);
  async function submit() {
    wait(true);
    try {
      await save("checks/settings", "POST", {
        ...x.target,
        minutes,
        threshold,
      });
      open(null);
      toast("检查设置已保存");
    } catch {
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title="检查设置"
      submit={submit}
      actions={<Buttons disabled={busy} />}
    >
      <h3>{x.name}</h3>
      <p>
        启用定时检查后，网关会定期连接这个目标。首次检查可能立即进行，繁忙时会排队。停用服务或连接会暂停检查。
      </p>
      <label>
        定时检查
        <select value={minutes} onChange={(e) => schedule(+e.target.value)}>
          {[0, 5, 15, 30, 60].map((n) => (
            <option key={n} value={n} disabled={!!n && !!x.reason}>
              {n ? "每 " + n + " 分钟" : "关闭"}
            </option>
          ))}
        </select>
      </label>
      <label>
        异常提醒
        <select value={threshold} onChange={(e) => set(+e.target.value)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              连续失败 {n} 次
            </option>
          ))}
        </select>
      </label>
      <p>
        手动和定时检查都会计数。达到阈值后在概览和通知里提醒，检查成功后自动清除。检查不会停用服务或修改授权。
      </p>
    </Modal>
  );
}
export function Health() {
  const { db, open, save, toast } = useHub(),
    [q, set] = useState(""),
    [bad, only] = useState(false),
    [busy, wait] = useState("");
  const all = targets(db),
    list = all.filter(
      (x) =>
        (!bad || (!x.reason && x.c?.error)) &&
        (x.name + " " + (x.profile?.label || ""))
          .toLowerCase()
          .includes(q.trim().toLowerCase()),
    );
  async function check(x) {
    wait(x.id);
    try {
      const r = await save("checks/run", "POST", x.target);
      const c = r.checks.find((c) => c.target === x.id);
      toast(c?.error || (c?.checked ? "检查通过" : "配置已变更，请重试"));
    } catch {
    } finally {
      wait("");
    }
  }
  return (
    <>
      <Heading
        title="健康检查"
        sub="定时检查默认关闭。可单独检查每个服务或环境。"
      >
        <input
          type="search"
          placeholder="搜索服务或环境"
          aria-label="搜索服务或环境"
          value={q}
          onChange={(e) => set(e.target.value)}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={bad}
            onChange={(e) => only(e.target.checked)}
          />
          仅看失败
        </label>
      </Heading>
      <div className="panel checkList">
        {list.map((x) => {
          const { item, profile, c, reason } = x;
          return (
            <div key={x.id} className="checkRow">
              <div className="checkName">
                <Mark item={item} />
                <div>
                  <button
                    className="link"
                    onClick={() => open({ type: "detail", item })}
                  >
                    {x.name}
                  </button>
                  <small>{profile?.label || item.ns}</small>
                </div>
              </div>
              <div>
                <span
                  className={
                    "status " +
                    (reason || !c?.checked
                      ? "idle"
                      : c.error
                        ? "error"
                        : "live")
                  }
                >
                  <i />
                  {reason
                    ? "不可检查"
                    : busy === x.id
                      ? "检查中…"
                      : !c?.checked
                        ? "未检查"
                        : c.error
                          ? "失败 " + c.failures + " 次"
                          : "正常"}
                </span>
                <small title={c?.checked ? clock(c.checked) : ""}>
                  {reason ||
                    (c?.checked
                      ? ago(+new Date(c.checked)) + " · " + c.ms + " ms"
                      : "尚无记录")}
                </small>
              </div>
              <div>
                <b>{c?.minutes ? "每 " + c.minutes + " 分钟" : "仅手动"}</b>
                <small>上次成功 {c?.passed ? clock(c.passed) : "—"}</small>
              </div>
              <div className="actions">
                <button
                  className="btn slim"
                  onClick={() => check(x)}
                  disabled={!!busy || !!reason}
                >
                  <Activity size={15} />
                  {busy === x.id ? "检查中" : "立即检查"}
                </button>
                <button
                  disabled={!!reason && !c?.minutes}
                  className="icon"
                  title="检查设置"
                  onClick={() => open({ type: "check-options", item: x })}
                >
                  <Settings2 size={17} />
                </button>
              </div>
              {!reason && c?.error && (
                <div className="checkError">
                  {x.alert ? "已提醒 · " : ""}
                  {c.error}
                </div>
              )}
            </div>
          );
        })}
        {!list.length && <div className="empty">没有匹配的检查目标</div>}
      </div>
      <p className="note">
        数据库和 SSH
        测试连接，云解析检查域名权限。远程服务会请求工具清单，托管服务会启动上传的程序读取清单。请只检查可信服务。
      </p>
    </>
  );
}
