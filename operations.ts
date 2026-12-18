import { retentionDays } from "./retention.ts";
import { dbWrites, isDb } from "./db-changes.ts";
import type pg from "pg";
import type { Router } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Problem, id, validate, type Item } from "./providers.ts";
import {
  loadConfig,
  seal,
  unseal,
  profiles,
  type Profile,
} from "./connections.ts";
import {
  invokeHost,
  mutations,
  operations,
  databaseChange,
  defaults,
} from "./drivers.ts";
import { permits, type Agent } from "./policy.ts";
import { isDeepStrictEqual } from "node:util";
const identifier = z.string().regex(/^[0-9a-f]{32}$/);
const accountData = z.object({
  alias: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  label: z.string().trim().min(1).max(36),
});
export const managed = (i: Item, tool: string) =>
  i.mode === "builtin" &&
  (i.ns === "xhs" ||
    (isDb(i.ns) &&
      (tool === "request_status" || dbWrites(i.ns).includes(tool))) ||
    (i.ns === "ssh" && operations.some((d) => d.name === tool)));
export async function hostCall(
  db: pg.Pool,
  profile: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
  first = false,
) {
  const row = (
    await db.query(
      `select k.encrypted,c.resource from host_keys k join connections c on c.id=k.profile join resources r on r.id=c.resource where k.profile=$1 and (k.active or $2) and c.enabled and r.doc->>'ns'='ssh' and r.doc->>'status'='live'`,
      [profile, first],
    )
  ).rows[0];
  if (!row) throw new Problem("主机运维连接未启用");
  const c = await loadConfig(db, profile, row.resource);
  if (!c.enabled) throw new Problem("主机连接已停用");
  const key = await unseal(profile, "ops", row.encrypted);
  if (
    key.host !== c.host ||
    key.username !== c.username ||
    key.port !== c.port ||
    key.fingerprint !== c.fingerprint
  )
    throw new Problem("运维连接已变化");
  return invokeHost(
    {
      ...c,
      auth: "key",
      privateKey: key.privateKey,
      password: "",
      passphrase: "",
    },
    payload,
    signal,
  );
}
export async function xhsCall(
  db: pg.Pool,
  account: string,
  tool: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
) {
  const service = (
    await db.query(
      "select id from resources where doc->>'ns'='ssh' and doc->>'mode'='builtin'",
    )
  ).rows[0];
  const target = (
    await db.query("select profile from host_keys where active and xhs")
  ).rows[0]?.profile;
  const host = (await profiles(db)).find(
    (p) =>
      p.resource === service?.id &&
      p.id === target &&
      p.operations &&
      p.enabled,
  );
  if (!host) throw new Problem("小红书运行主机不可用");
  return hostCall(
    db,
    host.id,
    { phase: "xhs", account, tool, keyword: args.keyword },
    signal,
  );
}
export async function createAccount(db: pg.Pool, raw: unknown, key = id()) {
  const d = accountData.parse(raw);
  const item = (
    await db.query(
      "select doc from resources where doc->>'ns'='xhs' and doc->>'mode'='builtin' and doc->>'status'='live'",
    )
  ).rows[0]?.doc;
  if (!item) throw new Problem("小红书服务未启用");
  const c = await db.connect();
  try {
    await c.query("begin");
    await c.query("select pg_advisory_xact_lock(783325)");
    const list = (await profiles(c)).filter((p) => p.resource === item.id);
    if (list.length >= 10) throw new Problem("已达到当前主机的 10 个账号上限");
    if (list.some((p) => p.alias === d.alias))
      throw new Problem("账号标识已存在");
    await xhsCall(db, key, "bootstrap");
    await c.query(
      "insert into connections(id,resource,alias,label,network,enabled,encrypted) values($1,$2,$3,$4,'public',true,$5)",
      [key, item.id, d.alias, d.label, await seal(key, item.id, d)],
    );
    await c.query("update hub set rev=rev+1");
    await c.query(
      "insert into audits(operation,target) values('xhs.create',$1)",
      [key],
    );
    await c.query("commit");
    return key;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
async function binding(
  db: pg.Pool,
  agent: string,
  profile: string,
  item: string,
  tool: string,
  consoleOnly: boolean,
) {
  const row = (
    await db.query(
      `select a.id,a.name,a.scope,a.grants,a.token,a.expires,a.expires>now() as valid,c.alias,c.encrypted,c.enabled,r.doc from agents a,connections c join resources r on r.id=c.resource where a.id=$1 and c.id=$2 and r.id=$3`,
      [agent, profile, item],
    )
  ).rows[0];
  if (
    !row ||
    !row.enabled ||
    row.doc.status !== "live" ||
    !managed(row.doc, tool) ||
    !permits(row, row.doc, tool, profile) ||
    (!consoleOnly && (!row.token || !row.valid))
  )
    throw new Problem("授权、连接或令牌已失效");
  const digest = createHash("sha256")
    .update(row.encrypted)
    .update(
      JSON.stringify([
        row.id,
        row.name,
        row.scope,
        row.token,
        row.expires,
        row.doc.time,
        row.alias,
        tool,
      ]),
    )
    .digest("hex");
  return { digest, item: row.doc as Item };
}
export function mountOperations(
  admin: Router,
  db: pg.Pool,
  origin: URL,
  notify?: (key: string) => Promise<void>,
) {
  const link = new URL("/#approvals", origin).href;
  const statusSql =
    "case when status='pending' and expires<=now() then 'expired' when status='running' and expires<now()-interval '2 minutes' then 'unknown' else status end";
  // 审批历史保留期限独立于请求本身的 10 分钟有效期。
  const requestDays = retentionDays("REQUEST_RETENTION_DAYS");
  const clear = async () => {
    await db.query(
      "update op_requests set status='expired',payload=null where status='pending' and expires<=now()",
    );
    await db.query(
      "delete from op_requests where created < now() - make_interval(days => $1::int)",
      [requestDays],
    );
  };
  setInterval(() => void clear().catch(() => {}), 60000).unref();
  admin.get("/requests", async (_req, res) => {
    const rows = (
      await db.query(
        `select id,owner_name as agent,alias,tool,created,expires,message,${statusSql} as state from op_requests order by (status='pending' and expires>now()) desc,created desc limit 100`,
      )
    ).rows;
    res.json(rows);
  });
  admin.get("/requests/:id", async (req, res) => {
    const row = (
      await db.query(
        "select * from op_requests where id=$1 and status='pending' and expires>now()",
        [identifier.parse(req.params.id)],
      )
    ).rows[0];
    if (!row) throw new Problem("申请已处理或过期");
    const { plan } = await unseal(row.id, "review", row.payload);
    res.json({ plan });
  });
  admin.post("/requests/:id/:decision", async (req, res) => {
    const key = identifier.parse(req.params.id);
    const decision = z.enum(["approve", "reject"]).parse(req.params.decision);
    const row = (
      await db.query(
        `update op_requests set status=$2 where id=$1 and status='pending' and expires>now() returning *`,
        [key, decision === "reject" ? "rejected" : "running"],
      )
    ).rows[0];
    if (!row) throw new Problem("申请已处理或过期，请刷新");
    let state = decision === "reject" ? "rejected" : "succeeded",
      message = "";
    try {
      await db.query("insert into audits(operation,target) values($1,$2)", [
        "review." + decision,
        key,
      ]);
      if (decision === "approve") {
        const payload = await unseal(key, "review", row.payload);
        const { digest, item } = await binding(
          db,
          row.agent,
          row.profile,
          row.resource,
          row.tool,
          payload.consoleOnly,
        );
        if (
          digest !== payload.digest ||
          payload.args.connection !== row.alias ||
          !mutations.includes(row.tool)
        )
          throw new Problem("目标或授权已变更，请重新申请");
        const def = item.defs.find((d) => d.name === row.tool);
        if (!def) throw new Problem("工具已变化");
        validate(def, payload.args);
        if (isDb(item.ns)) {
          if (!isDeepStrictEqual(item.defs, defaults[item.ns].defs))
            throw new Problem("数据库工具已更新，请重新申请");
          const config = await loadConfig(db, row.profile, item.id);
          await databaseChange(item.ns, config, row.tool, payload.args, {
            phase: "execute",
            revision: payload.revision,
          });
        } else if (row.tool === "add_account")
          await createAccount(db, payload.args);
        else {
          const out = await hostCall(db, row.profile, {
            phase: "execute",
            tool: row.tool,
            args: payload.args,
            revision: payload.revision,
          });
          if (out?.ok !== true)
            throw new Problem("未收到完成结果，请检查目标状态");
        }
      }
    } catch (e) {
      state = "failed";
      message = e instanceof Problem ? e.message : "执行未完成，请核对目标状态";
    }
    await db.query(
      "update op_requests set status=$2,message=$3,payload=null where id=$1",
      [key, state, message],
    );
    await db.query("insert into audits(operation,target) values($1,$2)", [
      "review." + state,
      key,
    ]);
    res.json({ state, message });
  });
  admin.post("/xhs", async (req, res) => {
    const key = await createAccount(db, req.body);
    res.json({ id: key });
  });
  admin.post("/xhs/:id/:action", async (req, res) => {
    const key = identifier.parse(req.params.id),
      action = z
        .enum(["check_login", "qrcode", "retire"])
        .parse(req.params.action);
    const row = (
      await db.query(
        "select c.resource from connections c join resources r on r.id=c.resource where c.id=$1 and r.doc->>'ns'='xhs' and r.doc->>'mode'='builtin' and r.doc->>'status'='live'",
        [key],
      )
    ).rows[0];
    if (!row) throw new Problem("账号不可用");
    if (action === "retire") {
      await xhsCall(db, key, "retire");
      const { remove } = await import("./connections.ts");
      const c = await db.connect();
      try {
        await c.query("begin");
        await c.query("update hub set rev=rev+1");
        await remove(c, row.resource, key);
        await c.query(
          "insert into audits(operation,target) values('xhs.retire',$1)",
          [key],
        );
        await c.query("commit");
      } catch (e) {
        await c.query("rollback");
        throw e;
      } finally {
        c.release();
      }
      res.json({ retired: true });
      return;
    }
    res.json(await xhsCall(db, key, action));
  });
  return async function submit(
    agent: Agent,
    i: Item,
    p: Profile,
    tool: string,
    args: Record<string, unknown>,
    consoleOnly: boolean,
    signal?: AbortSignal,
  ) {
    if (tool === "request_status") {
      const row = (
        await db.query(
          `select id,tool,${statusSql} as state,message,expires from op_requests where id=$1 and agent=$2 and profile=$3`,
          [identifier.parse(args.requestId), agent.id, p.id],
        )
      ).rows[0];
      if (!row) throw new Problem("找不到对应申请");
      return row;
    }
    const current = await binding(db, agent.id, p.id, i.id, tool, consoleOnly);
    if (!mutations.includes(tool)) {
      if (i.ns === "xhs") return xhsCall(db, p.id, tool, args, signal);
      return hostCall(db, p.id, { phase: "read", tool, args }, signal);
    }
    const key = id();
    const preview = isDb(i.ns)
      ? await databaseChange(
          i.ns,
          await loadConfig(db, p.id, i.id),
          tool,
          args,
          { phase: "preview" },
          signal,
        )
      : tool === "add_account"
        ? { plan: accountData.parse(args), revision: "" }
        : await hostCall(db, p.id, { phase: "preview", tool, args }, signal);
    if (!preview?.plan || typeof preview.revision !== "string")
      throw new Problem("无法预览此次操作");
    const payload = await seal(key, "review", {
      ...preview,
      args,
      digest: current.digest,
      consoleOnly,
    });
    const row = (
      await db.query(
        `insert into op_requests(id,agent,owner_name,profile,resource,alias,tool,payload)
  select $1,$2,$3,$4,$5,$6,$7,$8 where (select count(*) from op_requests where status='pending' and expires>now())<40 returning expires`,
        [key, agent.id, agent.name, p.id, i.id, p.alias, tool, payload],
      )
    ).rows[0];
    if (!row) throw new Problem("待确认队列已满");
    void notify?.(key).catch(() =>
      console.warn("Approval notification failed"),
    );
    return {
      state: "pending",
      requestId: key,
      expires: row.expires,
      approvalUrl: link,
      message: "尚未执行。请管理员核对并批准，再调用 request_status 查询。",
    };
  };
}
