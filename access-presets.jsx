import React, { useState } from "react";
import { defaultTools, isConnector, toolsFor } from "./data";
import { useHub } from "./main";

// 来源可能早于服务重发或连接替换。整份拒绝失效的快照，防止空范围意外变成全部工具。
function preview(source, db) {
  const access = {},
    lines = [];
  for (const key of source.grants) {
    const i = db.items.find((x) => x.id === key);
    if (
      !i ||
      (source.versions &&
        i.mode !== "builtin" &&
        source.versions[key] !== (i.grantRevision || i.id))
    )
      return;
    if (i.kind === "skill") {
      access[key] = {};
      lines.push("Skill · " + i.name);
      continue;
    }
    const entry = source.scope?.[key];
    if (isConnector(i)) {
      const entries = Object.entries(entry?.environments || {});
      if (!entries.length) return;
      for (const [pid, names] of entries) {
        const p = db.profiles.find((p) => p.id === pid && p.resource === key);
        if (
          !p ||
          !names.length ||
          names.some((n) => !toolsFor(i, p).tools.includes(n))
        )
          return;
        lines.push(i.name + " · " + p.alias + "　" + names.join("、"));
      }
      access[key] = entry;
    } else {
      const names = entry?.tools || defaultTools(i);
      if (!names.length || names.some((n) => !i.tools.includes(n))) return;
      access[key] = { tools: names };
      lines.push(i.name + "　" + names.join("、"));
    }
  }
  return { access, lines };
}
export function AccessPresets({ agent, access, lazy, apply, busy, wait }) {
  const { db, save, toast } = useHub(),
    [key, pick] = useState(""),
    [name, rename] = useState(""),
    [creating, create] = useState(false),
    [confirm, ask] = useState(false);
  const agents = db.agents.filter((x) => x.id !== agent?.id && x.grants.length);
  const source = [...db.templates, ...agents].find((x) => x.id === key);
  const copy = source && preview(source, db);
  const grants = Object.keys(access);
  function choose(k) {
    pick(k);
    ask(false);
    create(false);
  }
  async function store(remove) {
    wait(true);
    try {
      if (remove) await save("templates/" + key, "DELETE");
      else {
        const scope = Object.fromEntries(
          db.items
            .filter((i) => i.kind === "service" && access[i.id])
            .map((i) => [i.id, access[i.id]]),
        );
        await save("templates", "POST", {
          name: name.trim(),
          grants,
          scope,
          lazy,
        });
      }
      choose("");
      rename("");
      toast(remove ? "模板已删除，现有授权保持不变" : "模板已保存");
    } catch {
    } finally {
      wait(false);
    }
  }
  return (
    <section className="preset">
      <div className="presetBar">
        <select
          aria-label="复制授权"
          value={key}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">从 Agent 或模板复制授权…</option>
          {[
            [db.templates, "授权模板"],
            [agents, "其他 Agent"],
          ].map(
            ([rows, title]) =>
              rows.length > 0 && (
                <optgroup key={title} label={title}>
                  {rows.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </optgroup>
              ),
          )}
        </select>
        <button
          type="button"
          className="link"
          disabled={busy || !grants.length}
          onClick={() => {
            pick("");
            create(!creating);
          }}
        >
          {creating ? "取消" : "将当前授权存为模板"}
        </button>
      </div>
      {creating && (
        <>
          <div className="presetBar">
            <input
              aria-label="模板名称"
              placeholder="模板名称，例如 测试环境只读"
              maxLength={36}
              value={name}
              onChange={(e) => rename(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault();
              }}
            />
            <button
              type="button"
              className="btn slim"
              disabled={busy || !name.trim() || !grants.length}
              onClick={() => store(false)}
            >
              保存模板
            </button>
          </div>
          <small>
            保存当前勾选的工具、环境、技能和加载方式。不会修改 Agent
            或复制令牌。
          </small>
        </>
      )}
      {source && (
        <>
          {copy ? (
            <>
              <div className="presetPreview">
                {copy.lines.map((s, i) => (
                  <div key={i}>{s}</div>
                ))}
              </div>
              <small>
                {source.lazy ? "按需加载" : "直接加载"} ·
                复制会替换当前勾选，保存授权后才生效。名称和令牌不变。
              </small>
            </>
          ) : (
            <p className="errorText">
              来源中的资源已变更，请重新核对并创建模板。
            </p>
          )}
          <div className="presetBar">
            {copy && (
              <button
                className="btn slim"
                type="button"
                disabled={busy}
                onClick={() => {
                  apply(copy.access, source.lazy);
                  choose("");
                  toast("已复制，请核对后保存授权");
                }}
              >
                复制到当前授权
              </button>
            )}
            {source.versions && (
              <button
                type="button"
                disabled={busy}
                className="link"
                onClick={() => (confirm ? store(true) : ask(true))}
              >
                {confirm ? "确认删除此模板" : "删除模板"}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
export function BindingEditor({ host, existing, values, change, changed }) {
  const add = (kind) =>
    change([
      ...values,
      {
        kind,
        name:
          kind === "bearer"
            ? "Authorization"
            : kind === "header"
              ? "X-API-Key"
              : "",
        value: "",
      },
    ]);
  function patch(index, diff) {
    change(values.map((x, j) => (j === index ? { ...x, ...diff } : x)));
  }
  return (
    <section className="preset">
      <div className="presetBar">
        <h3>{host ? "运行环境变量" : "访问凭据"}</h3>
        {host ? (
          <button
            className="link"
            type="button"
            disabled={values.length >= 12}
            onClick={() => add("env")}
          >
            ＋ 添加变量
          </button>
        ) : (
          <>
            <button
              className="link"
              type="button"
              disabled={
                values.length >= 12 || values.some((x) => x.kind === "bearer")
              }
              onClick={() => add("bearer")}
            >
              ＋ Bearer
            </button>
            <button
              className="link"
              type="button"
              disabled={values.length >= 12}
              onClick={() => add("header")}
            >
              ＋ 请求头
            </button>
          </>
        )}
      </div>
      {values.map((x, j) => {
        const keep =
          !changed &&
          existing?.some((o) => o.name === x.name && o.kind === x.kind);
        return (
          <div className="bindingRow" key={j}>
            <input
              aria-label="配置名称"
              disabled={x.kind === "bearer"}
              value={x.kind === "bearer" ? "Bearer" : x.name}
              placeholder={host ? "APP_KEY" : "X-API-Key"}
              maxLength={64}
              required
              onChange={(e) => patch(j, { name: e.target.value })}
            />
            <input
              type="password"
              aria-label="配置值"
              autoComplete="new-password"
              value={x.value || ""}
              required={!keep}
              placeholder={
                keep
                  ? "已保存，留空保留"
                  : x.kind === "bearer"
                    ? "只填令牌"
                    : "输入值"
              }
              maxLength={2048}
              onChange={(e) => patch(j, { value: e.target.value })}
            />
            <button
              type="button"
              className="link"
              onClick={() => change(values.filter((_, k) => j !== k))}
            >
              移除
            </button>
          </div>
        );
      })}
      <small>
        {host
          ? "仅在运行时注入，容器仍无网络。变量名请用大写字母、数字和下划线。"
          : "只发给此 HTTPS 地址。自定义请求头需以 X- 开头。"}
      </small>
      {(values.length > 0 || existing?.length > 0) && (
        <small>
          加密保存，只交给可信服务。更换地址、入口或服务包需重填或移除。修改凭据后需要重新授权。
        </small>
      )}
    </section>
  );
}
