import { UserRound, KeyRound, Eye, EyeOff, ArrowRight } from "lucide-react";
import React, { useState, useEffect } from "react";
import { Brand } from "./art";
// 其他标签页切换账号时，拒绝把当前表单提交到另一个工作区。
let workspace;
export async function api(
  path,
  method = "GET",
  data,
  rev,
  zip,
  initial = false,
) {
  const headers = { "X-Relay": "1" };
  if (workspace && path.startsWith("v1/")) headers["X-Workspace"] = workspace;
  if (rev !== undefined) headers["If-Match"] = String(rev);
  if (zip) {
    // 凭据和 ZIP 一起放入请求体，避免写进代理可能记录的请求头。
    headers["Content-Type"] = "application/octet-stream";
    const info = new TextEncoder().encode(JSON.stringify(data));
    const size = new DataView(new ArrayBuffer(4));
    size.setUint32(0, info.length);
    zip = new Blob([size, info, zip]);
  } else if (data) headers["Content-Type"] = "application/json";
  const r = await fetch("/api/" + path, {
    method,
    headers,
    body: zip || JSON.stringify(data),
    credentials: "same-origin",
    cache: "no-store",
  });
  const result = await r
    .json()
    .catch(() => ({ error: "请求失败，请检查连接" }));
  if (!r.ok) {
    if (r.status === 401 && initial) return null;
    if (r.status === 401 && path !== "login") location.reload();
    throw new Error(result.error || "请求失败");
  }
  if (path.startsWith("v1/state") && result.auth)
    workspace = result.auth.workspaceId;
  return result;
}
const setup = location.hash === "#setup";
const closed = location.hash === "#setup-closed";
if (location.hash.includes("=") || closed) history.replaceState(null, "", "/");

function AccountField({ initial, locked = false }) {
  return (
    <label>
      管理员账号
      <span className="authInput">
        <UserRound aria-hidden="true" />
        <input
          required
          autoComplete="username"
          name="username"
          defaultValue={initial}
          readOnly={locked}
          maxLength={32}
          minLength={3}
          placeholder="请输入账号"
          autoCapitalize="none"
          spellCheck="false"
        />
      </span>
    </label>
  );
}
function Password({ name = "password", title = "密码", fresh = false }) {
  const [visible, show] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className="authField">
      <label htmlFor={"rh-" + name}>{title}</label>
      <div className="authInput passwordInput">
        <KeyRound aria-hidden="true" />
        <input
          id={"rh-" + name}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={fresh ? "new-password" : "current-password"}
          required
          minLength={fresh ? 12 : 1}
          maxLength={256}
          placeholder={
            name === "confirmPassword"
              ? "请再次输入密码"
              : fresh
                ? "至少 12 个字符"
                : "请输入" + title
          }
        />
        <button
          type="button"
          aria-label={visible ? "隐藏" + title : "显示" + title}
          onClick={() => show(!visible)}
        >
          <Icon size={17} />
        </button>
      </div>
    </div>
  );
}
function Remember({ checked = false }) {
  return (
    <label className="remember">
      <input type="checkbox" name="remember" defaultChecked={checked} />
      30 天内保持登录
    </label>
  );
}
function Failure({ message }) {
  return message ? (
    <div className="errorText" role="alert">
      {message}
    </div>
  ) : null;
}
function Shell({ children }) {
  return (
    <main className="login">
      <div className="panel pref authCard">
        <Brand />
        {children}
      </div>
    </main>
  );
}
export function PasswordSettings({ auth }) {
  const [error, fail] = useState(""),
    [busy, setBusy] = useState(false);
  const first = !auth;
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const password = data.get("password");
    if (password !== data.get("confirmPassword"))
      return fail("两次输入的密码不一致");
    fail("");
    setBusy(true);
    try {
      const credentials = {
        username: data.get("username").trim(),
        password,
        remember: data.has("remember"),
      };
      if (first) {
        await api("setup", "POST", credentials);
        history.replaceState(null, "", "/");
        await api("login", "POST", credentials);
      } else {
        await api("v1/password", "POST", {
          ...credentials,
          currentPassword: data.get("currentPassword"),
        });
      }
      sessionStorage.setItem(
        "rh-auth-status",
        first ? "管理员账号已设置" : "密码已更新，其他设备已退出",
      );
      location.reload();
    } catch (err) {
      fail(err.message);
      setBusy(false);
    }
  }
  return (
    <form
      className={first ? "authForm" : "panel pref authForm"}
      onSubmit={save}
    >
      <div className="authHeading">
        <h2>{first ? "设置管理员账号" : "修改密码"}</h2>
        <p>
          {first
            ? "设置完成后，直接用账号和密码登录管理中心。"
            : "保存新密码后，其他设备将退出登录。已签发的 Agent 令牌继续有效。"}
        </p>
      </div>
      <AccountField initial={auth?.username || "admin"} locked={!first} />
      {first && (
        <small className="authHint">
          3 至 32
          位，可用英文字母、数字、点、下划线或短横线。保存后账号名不可更改。
        </small>
      )}
      {!first && <Password name="currentPassword" title="当前密码" />}
      <Password title={first ? "设置密码" : "新密码"} fresh />
      <Password
        name="confirmPassword"
        title={first ? "确认密码" : "确认新密码"}
        fresh
      />
      <Remember checked={auth?.remembered} />
      <Failure message={error} />
      <button disabled={busy} className="btn primary">
        {busy ? "正在保存…" : first ? "保存并进入控制台" : "保存新密码"}
      </button>
    </form>
  );
}

export function Login({ children }) {
  const [state, setState] = useState(undefined),
    [first, showSetup] = useState(false);
  const [error, fail] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    document.title = "登录管理中心 · RelayHub";
    async function init() {
      try {
        if (setup && (await api("setup/verify", "POST", {})).ready) {
          document.title = "设置管理员账号 · RelayHub";
          showSetup(true);
          return;
        }
        if (closed || setup) {
          history.replaceState(null, "", "/");
          fail("首次设置入口已失效或账号已设置。已有账号请直接登录。");
        }
        setState(
          await api(
            "v1/state?recent=5",
            "GET",
            undefined,
            undefined,
            undefined,
            true,
          ),
        );
      } catch (err) {
        fail(err.message);
        setState(null);
      }
    }
    init();
  }, []);
  if (first)
    return (
      <Shell>
        <PasswordSettings />
      </Shell>
    );
  if (state === undefined)
    return (
      <Shell>
        <p role="status">正在检查登录状态…</p>
      </Shell>
    );
  if (state) return children(state);
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    fail("");
    try {
      await api("login", "POST", {
        username: data.get("username").trim(),
        password: data.get("password"),
        remember: data.has("remember"),
      });
      setState(await api("v1/state?recent=5"));
    } catch (err) {
      fail(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell>
      <form className="authForm" onSubmit={submit}>
        <div className="authHeading">
          <h2>登录管理中心</h2>
        </div>
        <AccountField />
        <Password />
        <Remember />
        <Failure message={error} />
        <button disabled={busy} className="btn primary">
          {busy ? "正在登录…" : "登录控制台"}
          <ArrowRight />
        </button>
      </form>
    </Shell>
  );
}
