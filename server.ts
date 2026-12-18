import { integrations } from "./integrations.ts";
import { mountNodes } from "./nodes.ts";
import { workspaces, type Space } from "./spaces.ts";
import {
  loadBindings,
  persistBindings,
  prepareBindings,
  type Binding,
} from "./bindings.ts";
import { callDetail, mountInsights } from "./insights.ts";
import { mountHealth } from "./health.ts";
import { retentionDays } from "./retention.ts";
import { mountOperations, managed } from "./operations.ts";
import { connector, execute, defaults } from "./drivers.ts";
import {
  mountConnections,
  loadConfig,
  profiles,
  provision,
} from "./connections.ts";
import {
  type Agent,
  buildCatalog,
  checkDependencies,
  describe,
  permits,
  scopeSchema,
  verifyScope,
} from "./policy.ts";
import {
  alicloud,
  dnsCall,
  readKey,
  dnsTools,
  DnsProblem,
  checkZones,
} from "./alidns.ts";
import { mountAuth } from "./auth.ts";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { rateLimit } from "express-rate-limit";
import { createHash, randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import { z } from "zod";
import { Server, createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  checkURL,
  discover,
  via,
  id,
  validate,
  unpack,
  Problem,
  schema,
  type Item,
} from "./providers.ts";

// 在建立连接前验证保留期限，配置遗漏按原有 30 天处理，非法值不能触发误删。
const callLogDays = retentionDays("CALL_LOG_RETENTION_DAYS");
const pool = new pg.Pool({
  max: 6,
  connectionTimeoutMillis: 4000,
  statement_timeout: 8000,
});
pool.on("error", () => console.error("PostgreSQL connection lost"));
const origin = new URL(process.env.PUBLIC_URL || "http://127.0.0.1:18493");
const app = express();
app.disable("x-powered-by");
if (origin.protocol === "https:") app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src data: 'self'; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  if (req.path === "/healthz") return next();
  if (
    ![origin.host, "127.0.0.1:18493", "localhost:18493"].includes(
      req.get("host") || "",
    )
  )
    return res.sendStatus(403);
  if (
    req.get("origin") &&
    // Only the local, single-use first-run form may originate from a file URL.
    !(
      req.get("origin") === "null" &&
      req.method === "POST" &&
      req.path === "/api/setup/start"
    ) &&
    ![
      origin.origin,
      "http://127.0.0.1:18493",
      "http://localhost:18493",
    ].includes(req.get("origin")!)
  )
    return res.sendStatus(403);
  next();
});
app.get("/healthz", async (_, res) => {
  await pool.query("select 1");
  res.json({ ok: true });
});
app.use("/api", express.json({ limit: "850kb" }));
const { dispatch } = await workspaces(pool, startSpace);
app.use(dispatch);
async function startSpace(space: Space) {
  const { db, router: app } = space;
  const prefix = space.id ? "/w/" + space.id : "";
  await db.query(`
CREATE TABLE IF NOT EXISTS hub(id int PRIMARY KEY,rev int NOT NULL DEFAULT 0,workspace text NOT NULL DEFAULT '个人工作区');
INSERT INTO hub(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS resources(id text PRIMARY KEY,doc jsonb NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS namespace ON resources ((doc->>'kind'),(doc->>'ns'));
CREATE TABLE IF NOT EXISTS versions(uid text PRIMARY KEY,item_id text NOT NULL,doc jsonb NOT NULL,created timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS agents(id text PRIMARY KEY,name text NOT NULL UNIQUE,grants text[] NOT NULL,token text UNIQUE,expires timestamptz);
CREATE TABLE IF NOT EXISTS calls(seq bigserial PRIMARY KEY,doc jsonb NOT NULL,created timestamptz DEFAULT now());
-- 按稳定的 Agent ID 追踪网关使用情况。旧日志只有名称，无法区分改名、重名和后台测试。
ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_seen timestamptz;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS old_token text;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS grace_until timestamptz;
CREATE INDEX IF NOT EXISTS calls_agent_recent ON calls ((doc->>'agentId'),seq DESC) WHERE doc ? 'agentId';
CREATE INDEX IF NOT EXISTS calls_time_ms ON calls (((doc->>'time')::bigint) DESC);
CREATE TABLE IF NOT EXISTS runtime_configs(resource text PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,revision text NOT NULL,encrypted bytea NOT NULL);
CREATE TABLE IF NOT EXISTS access_templates(id text PRIMARY KEY,name text NOT NULL UNIQUE,doc jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS audits(seq bigserial PRIMARY KEY,operation text,target text,created timestamptz DEFAULT now());
`);
  await provision(db);
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");

  const publicDoc = ({ artifact, ...rest }: Item) => rest;
  const first = async (sql: string, args: unknown[] = []) =>
    (await db.query(sql, args)).rows[0];
  const getItem = async (key: string): Promise<Item | undefined> =>
    (await first("SELECT doc FROM resources WHERE id=$1", [key]))?.doc;
  const items = async (): Promise<Item[]> =>
    (await db.query("SELECT doc FROM resources ORDER BY id")).rows.map(
      (r) => r.doc,
    );
  const identifier = z.string().regex(/^[a-f0-9]{32}$/);
  async function snapshot(recent = 200) {
    const settings = await first("select * from hub");
    const agents = (
      await db.query(
        // 每个 Agent 只取最后一条外部调用，避免受首页最近 200 条日志的限制。
        `SELECT id,name,grants,scope,lazy,expires,grace_until AS "graceUntil",last_seen AS "lastSeen",
        (SELECT jsonb_build_object('time',doc->'time','tool',doc->'tool','failed',coalesce(doc->>'error','') <> '')
          FROM calls WHERE doc ? 'agentId' AND doc->>'agentId'=agents.id
          ORDER BY seq DESC LIMIT 1) AS "lastCall"
        FROM agents ORDER BY name`,
      )
    ).rows;
    const logs = (
      await db.query(callDetail + " order by c.seq desc limit $1", [recent])
    ).rows.map(({ doc, approval }) => ({ ...doc, approval }));
    return {
      workspace: settings.workspace,
      rev: settings.rev,
      agents,
      profiles: await profiles(db),
      templates: (
        await db.query("select id,name,doc from access_templates order by name")
      ).rows.map((r) => ({ id: r.id, name: r.name, ...r.doc })),
      checks: await healthState(),
      nodes: await nodes.state(),
      feishu: await integrationsApi.state(),
      callLogDays,
      pending: Number(
        (
          await first(
            "select count(*) as n from op_requests where status='pending' and expires>now()",
          )
        ).n,
      ),
      items: (await items()).map(publicDoc),
      logs,
      url: new URL(prefix + "/mcp", origin).href,
    };
  }
  const admin = await mountAuth(app, db, space.id);
  space.admin = admin;
  const integrationsApi = await integrations(
    admin,
    db,
    origin,
    change,
    snapshot,
  );
  const submitOperation = mountOperations(
    admin,
    db,
    origin,
    integrationsApi.notify,
  );
  admin.get("/state", async (req, res) =>
    res.json({
      ...(await snapshot(req.query.recent === "5" ? 5 : 200)),
      auth: res.locals.auth,
    }),
  );
  admin.get("/versions/:id", async (req, res) =>
    res.json(
      (
        await db.query(
          "SELECT uid,created,doc->>'ver' AS ver FROM versions WHERE item_id=$1 ORDER BY created DESC LIMIT 30",
          [identifier.parse(req.params.id)],
        )
      ).rows,
    ),
  );
  admin.get("/audit", async (_, res) =>
    res.json(
      (
        await db.query(
          "select operation,target,created from audits order by seq desc limit 200",
        )
      ).rows,
    ),
  );
  async function change(
    req: Request,
    target: string,
    fn: (c: pg.PoolClient) => Promise<unknown>,
  ) {
    const c = await db.connect();
    try {
      await c.query("begin");
      const row = await c.query(
        "UPDATE hub SET rev=rev+1 WHERE rev=$1 RETURNING rev",
        [Number(req.get("If-Match")) || 0],
      );
      if (!row.rowCount) throw new Problem("工作区已发生变化，请刷新后重试");
      await fn(c);
      await c.query("insert into audits(operation,target) values ($1,$2)", [
        req.method + " " + req.path,
        target,
      ]);
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  }
  admin.post("/settings", async (req, res) => {
    const ws = z.string().trim().min(1).max(24).parse(req.body.workspace);
    await change(req, "workspace", (c) =>
      c.query("update hub set workspace=$1", [ws]),
    );
    res.json(await snapshot());
  });
  mountConnections(admin, db, change, snapshot, getItem);
  mountInsights(admin, db);
  const nodes = await mountNodes(
    app,
    admin,
    db,
    prefix,
    change,
    snapshot,
    () => space.enabled,
  );
  const healthState = await mountHealth(
    admin,
    db,
    change,
    snapshot,
    getItem,
    () => space.enabled,
    nodes.call,
  );
  admin.post("/resources/:id/guide", async (req, res) => {
    const key = identifier.parse(req.params.id);
    const guide = z.string().trim().max(12000).parse(req.body.guide);
    await change(req, key, async (c) => {
      const r = await c.query(
        "update resources set doc=jsonb_set(doc,'{guide}',to_jsonb($2::text)) where id=$1 and doc->>'kind'='service'",
        [key, guide],
      );
      if (!r.rowCount) throw new Problem("服务不存在");
    });
    res.json(await snapshot());
  });
  const agentData = z.object({
    scope: scopeSchema.optional(),
    lazy: z.boolean().optional(),
    name: z.string().trim().min(1).max(36),
    grants: z.array(identifier).max(500),
  });
  admin.delete("/templates/:id", async (req, res) => {
    const key = identifier.parse(req.params.id);
    await change(req, key, (c) =>
      c.query("delete from access_templates where id=$1", [key]),
    );
    res.json(await snapshot());
  });
  admin.post(["/agents", "/agents/:id", "/templates"], async (req, res) => {
    const data = agentData.parse(req.body);
    const key = req.params.id ? identifier.parse(req.params.id) : id();
    await change(req, key, async (c) => {
      const grants = [...new Set(data.grants)];
      const resources = (
        await c.query("select doc from resources where id=ANY($1::text[])", [
          grants,
        ])
      ).rows.map((r) => r.doc as Item);
      if (resources.length !== grants.length) throw new Problem("资源已变更");
      const prev = req.params.id
        ? (await c.query("select scope,lazy from agents where id=$1", [key]))
            .rows[0]
        : undefined;
      const scope =
        data.scope ??
        scopeSchema.parse(
          Object.fromEntries(
            Object.entries(prev?.scope || {}).filter(([id]) =>
              grants.includes(id),
            ),
          ),
        );
      verifyScope(resources, await profiles(c), scope);
      if (req.path === "/templates") {
        // 模板只存显式权限和资源版本。保存模板不会修改任何 Agent，也不包含令牌。
        if (
          !grants.length ||
          resources.some((i) => i.kind === "service" && !scope[i.id])
        )
          throw new Problem("请先选择要保存的工具或技能");
        const versions = Object.fromEntries(
          resources
            .filter((i) => i.mode !== "builtin")
            .map((i) => [i.id, i.grantRevision || i.id]),
        );
        await c.query(
          "insert into access_templates(id,name,doc) values($1,$2,$3)",
          [key, data.name, { grants, scope, lazy: !!data.lazy, versions }],
        );
        return;
      }
      const r = await c.query(
        req.params.id
          ? "update agents set name=$2,grants=$3,scope=$4,lazy=$5 where id=$1"
          : "insert into agents(id,name,grants,scope,lazy) values($1,$2,$3,$4,$5)",
        [key, data.name, grants, scope, data.lazy ?? prev?.lazy ?? false],
      );
      if (!r.rowCount) throw new Problem("Agent 不存在");
    });
    res.json(await snapshot());
  });
  admin.post("/agents/:id/token", async (req, res) => {
    const grace = z
      .union([z.literal(0), z.literal(15), z.literal(60), z.literal(1440)])
      .default(0)
      .parse(req.body.grace);
    const key = identifier.parse(req.params.id),
      token =
        req.body.revoke === true
          ? null
          : "rh_" + randomBytes(32).toString("hex");
    await change(req, key, async (c) => {
      const r = await c.query(
        `update agents set
        old_token=case when $3::int>0 and expires>now() then token end,
        grace_until=case when $3::int>0 and expires>now() then least(expires,now()+make_interval(mins=>$3)) end,
        token=$2,expires=case when $2::text is null then null else now()+interval '90 days' end where id=$1`,
        [key, token ? hash(token) : null, token ? grace : 0],
      );
      if (!r.rowCount) throw new Problem("Agent 不存在");
    });
    res.json({ ...(await snapshot()), secret: token });
  });
  admin.post("/resources/:id/grants", async (req, res) => {
    const key = identifier.parse(req.params.id),
      grants = z.array(identifier).parse(req.body.grants);
    await change(req, key, async (c) => {
      const resource = await getItem(key);
      if (!resource || connector(resource))
        throw new Problem("请在 Agent 授权中选择环境和工具");
      await c.query(
        "update agents set grants=case when id=ANY($2::text[]) then array_append(array_remove(grants,$1),$1) else array_remove(grants,$1) end",
        [key, grants],
      );
    });
    res.json(await snapshot());
  });
  admin.delete(["/resources/:id", "/agents/:id"], async (req, res) => {
    const key = identifier.parse(req.params.id);
    await change(req, key, async (c) => {
      if (req.path.startsWith("/agents/"))
        await c.query("delete from agents where id=$1", [key]);
      else {
        await c.query(
          "update agents set scope=scope-$1::text,grants=array_remove(grants,$1)",
          [key],
        );
        const resource = await getItem(key);
        if (resource && connector(resource))
          throw new Problem("内置连接器可以停用，连接可单独删除");
        await c.query("delete from resources where id=$1", [key]);
      }
    });
    res.json(await snapshot());
  });
  let publishing = false;
  admin.post(
    ["/resources", "/resources/:id", "/resources/:id/rollback"],
    express.raw({
      type: ["application/zip", "application/octet-stream"],
      limit: "21mb",
    }),
    async (req, res) => {
      if (publishing) throw new Problem("已有发布正在处理，稍后再试");
      publishing = true;
      let fresh: string | undefined;
      try {
        const key = req.params.id ? identifier.parse(req.params.id) : id(),
          prev = await getItem(key);
        if (req.params.id && !prev) throw new Problem("资源不存在");
        const rollback = req.path.endsWith("/rollback");
        if (prev?.mode === "node") {
          if (rollback || Buffer.isBuffer(req.body))
            throw new Problem("节点服务只能启用或停用");
          const status = z.enum(["idle", "live"]).parse(req.body.status);
          await change(req, key, (c) =>
            c.query("update resources set doc=$2 where id=$1", [
              key,
              { ...prev, status, time: Date.now() },
            ]),
          );
          return res.json({ ...(await snapshot()), updated: key });
        }
        if (prev?.mode === "builtin") {
          if (
            rollback ||
            Buffer.isBuffer(req.body) ||
            (prev.ns !== "alidns" && !connector(prev))
          )
            throw new Problem("内置服务仅支持启用或停用");
          const status = z.enum(["idle", "live"]).parse(req.body?.status);
          if (status === "live" && prev.ns === "alidns") {
            if (!isDeepStrictEqual(prev.defs, dnsTools))
              throw new Problem("工具版本已变化，请重新发布 DNS 服务");
            await checkZones(alicloud(await readKey()));
          }
          await change(req, key, async (c) => {
            const r = await c.query(
              "update resources set doc=$2 where id=$1 and doc=$3",
              [key, { ...prev, status, time: Date.now() }, prev],
            );
            if (!r.rowCount) throw new Problem("服务信息已变化，请刷新后重试");
          });
          return res.json({ ...(await snapshot()), updated: key });
        }
        let raw = req.body;
        if (Buffer.isBuffer(req.body)) {
          if (req.is("application/octet-stream")) {
            if (req.body.length < 4) throw new Problem("上传格式无效");
            const len = req.body.readUInt32BE();
            if (len > 850 * 1024 || len + 4 >= req.body.length)
              throw new Problem("上传元数据无效");
            raw = JSON.parse(req.body.subarray(4, 4 + len).toString("utf8"));
            req.body = req.body.subarray(4 + len);
          } else {
            raw = JSON.parse(
              Buffer.from(req.get("X-Metadata") || "", "base64").toString(
                "utf8",
              ),
            );
            if (raw?.variables) throw new Problem("请通过请求体提交凭据");
          }
          if (req.body.length > 20 * 1024 * 1024)
            throw new Problem("服务包超过 20 MB");
        }
        const source: Item | undefined = rollback
          ? (
              await first(
                "select doc from versions where item_id=$1 and uid=$2",
                [key, identifier.parse(raw.version)],
              )
            )?.doc
          : prev;
        if (rollback && !source) throw new Problem("找不到历史版本");
        const data = schema.parse(rollback ? source : raw);
        if (
          prev &&
          (data.kind !== prev.kind ||
            data.ns !== prev.ns ||
            data.mode !== prev.mode)
        )
          throw new Problem("标识和接入方式不可更改");
        const i: Item = {
          ...data,
          guide: prev?.guide,
          id: key,
          key: data.kind,
          time: Date.now(),
          defs: [],
          tools: [],
        };
        if (i.mode !== "host" && i.domains?.length)
          throw new Problem("仅托管服务可以设置出网域名");
        if (i.kind !== "skill" && i.dependencies?.length)
          throw new Problem("仅技能可以设置依赖");
        let values: Binding[] = [];
        if (i.kind === "skill") {
          if (
            !i.body?.trim() ||
            Buffer.byteLength(i.body) > 131072 ||
            Buffer.isBuffer(req.body)
          )
            throw new Problem("请提交 128 KB 内的技能正文");
        } else {
          if (i.ns.length > 24) throw new Problem("工具命名空间最长 24 字符");
          if (i.mode === "host") {
            if (
              !i.entry ||
              !i.runtime ||
              !/^[A-Za-z0-9_][A-Za-z0-9._/-]*\.(?:[cm]?js|py)$/.test(i.entry) ||
              i.entry.includes("..") ||
              (i.runtime === "Python") !== i.entry.endsWith(".py")
            )
              throw new Problem("启动入口无效");
            i.artifact = Buffer.isBuffer(req.body)
              ? (fresh = await unpack(i, req.body))
              : source?.artifact;
            if (!i.artifact) throw new Problem("请上传服务包");
          } else if (i.mode === "remote" && i.url) checkURL(i.url);
          else throw new Problem("服务配置无效");
          // 回滚只恢复代码和定义，历史版本不存凭据。目标变化时阻止复用当前密钥。
          values = await prepareBindings(
            db,
            i,
            prev,
            rollback ? undefined : raw.variables,
          );
          if (
            i.status === "idle" &&
            (i.bindingId === prev?.bindingId || !i.bindingId) &&
            prev &&
            !fresh &&
            !rollback &&
            i.entry === prev.entry &&
            i.url === prev.url
          )
            i.defs = prev.defs;
          else
            i.defs = await via(i, (c) => discover(c, i.ns), undefined, values);
          i.tools = i.defs.map((d) => d.name);
        }
        const changed =
          prev &&
          (!isDeepStrictEqual(prev.defs, i.defs) ||
            prev.url !== i.url ||
            prev.entry !== i.entry ||
            prev.artifact !== i.artifact ||
            prev.bindingId !== i.bindingId ||
            !isDeepStrictEqual(prev.domains || [], i.domains || []) ||
            !isDeepStrictEqual(prev.dependencies || [], i.dependencies || []) ||
            prev.body !== i.body);
        // 停用或改名不影响授权快照。换包、换凭据或工具变化时，旧模板需重新核对。
        i.grantRevision = changed ? id() : prev?.grantRevision || key;
        await change(req, key, async (c) => {
          if (
            i.kind === "skill" &&
            i.dependencies?.length &&
            (!prev ||
              !isDeepStrictEqual(prev.dependencies, i.dependencies) ||
              (prev.status !== i.status && i.status === "live"))
          )
            checkDependencies(
              i,
              (await c.query("select doc from resources")).rows.map(
                (r) => r.doc,
              ),
            );
          if (changed)
            await c.query(
              "update agents set scope=scope-$1::text,grants=array_remove(grants,$1)",
              [key],
            );
          await c.query(
            "insert into resources values($1,$2) on conflict(id) do update set doc=excluded.doc",
            [key, i],
          );
          if (i.bindingId !== prev?.bindingId)
            await persistBindings(c, i, values);
          if (changed)
            await c.query("delete from service_checks where resource=$1", [
              key,
            ]);
          await c.query(
            "insert into versions(uid,item_id,doc) values($1,$2,$3)",
            [id(), key, i],
          );
        });
        fresh = undefined;
        res.json({ ...(await snapshot()), updated: key, review: !!changed });
      } finally {
        publishing = false;
        if (fresh)
          await rm("/store/" + fresh, { recursive: true, force: true });
      }
    },
  );

  type Principal = { key: string; digest?: string };
  async function identity(p: Principal): Promise<Agent> {
    const auth = p.digest
      ? await first(
          "select id,name,grants,scope,lazy from agents where id=$1 and (token=$2 or (old_token=$2 and grace_until>now())) and expires>now()",
          [p.key, p.digest],
        )
      : await first(
          "select id,name,grants,scope,lazy from agents where id=$1",
          [p.key],
        );
    if (!auth) throw new Problem("Agent 不存在或令牌已失效");
    return auth;
  }
  const skillList = {
    name: "hub__list_skills",
    description:
      "Find granted skills by name or description. Call hub__read_skill to retrieve instructions.",
    inputSchema: {
      type: "object" as const,
      properties: { query: { type: "string" } },
      additionalProperties: false,
    },
  };
  const skillRead = {
    name: "hub__read_skill",
    description:
      "Read an authorized skill by its namespace. Returns Markdown instructions, not executable code.",
    inputSchema: {
      type: "object" as const,
      properties: { name: { type: "string" }, version: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
  };
  async function catalog(p: Principal) {
    const agent = await identity(p);
    const [resources, connections] = await Promise.all([items(), profiles(db)]);
    return buildCatalog(agent, resources, connections, [skillList, skillRead]);
  }
  admin.get("/agents/:id/preview", async (req, res) => {
    const cat = await catalog({ key: identifier.parse(req.params.id) });
    res.json({
      tools: cat.tools,
      mcps: cat.mcps.map(({ info, tools, guide }) => ({
        ...info,
        guide,
        tools,
      })),
      blocked: cat.blocked,
      skills: cat.skills.map((i) => ({ name: i.ns, title: i.name })),
    });
  });
  const response = (value: string, isError = false) => ({
    content: [{ type: "text" as const, text: value }],
    isError,
  });
  let running = 0;
  async function call(
    p: Principal,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const time = Date.now();
    let service = "",
      error = "",
      agent = p.key,
      environment = "",
      version = "",
      requestId = "";
    if (running >= 3) return response("调用繁忙，请稍后再试", true);
    running++;
    try {
      const cat = await catalog(p);
      agent = cat.agent.name;
      const def = cat.tools.find((t) => t.name === name);
      if (!def) throw new Problem("工具未授权或已停用");
      validate(def, args);
      if (name === "hub__call_tool") {
        name = String(args.name);
        const dispatched = cat.direct.find((t) => t.name === name);
        if (!dispatched) throw new Problem("工具未授权或已停用");
        args = args.arguments as Record<string, unknown>;
        validate(dispatched, args);
      } else if (
        [
          "hub__list_mcps",
          "hub__get_mcp",
          "hub__list_tools",
          "hub__search_tools",
        ].includes(name)
      ) {
        service = "RelayHub";
        return response(JSON.stringify(describe(cat, name, args)));
      }
      if (name === skillList.name) {
        service = "Skills";
        const q = String(args.query || "").toLowerCase();
        return response(
          JSON.stringify(
            cat.skills
              .filter((i) => (i.ns + i.name + i.desc).toLowerCase().includes(q))
              .map((i) => ({
                name: i.ns,
                title: i.name,
                description: i.desc,
                version: i.ver,
                dependencies: i.dependencies || [],
              })),
          ),
        );
      }
      if (name === skillRead.name) {
        const i = cat.skills.find(
          (s) =>
            s.ns === args.name && (!args.version || s.ver === args.version),
        );
        if (!i) throw new Problem("未授权或版本不可用");
        service = i.name;
        version = i.ver;
        return response(i.body!);
      }
      const m = cat.mcps.find((m) => m.tools.some((t) => t.name === name))!;
      const i = m.item,
        local = name.slice(i.ns.length + 2);
      service = i.name;
      version = i.ver;
      if (connector(i)) {
        const profile = m.candidates.find((t) => t.alias === args.connection);
        if (!profile || !isDeepStrictEqual(i.defs, defaults[i.ns].defs))
          throw new Problem("环境未授权或服务已更新");
        environment = profile.alias;
        if (managed(i, local)) {
          const out = await submitOperation(
            cat.agent,
            i,
            profile,
            local,
            args,
            !p.digest,
            signal,
          );
          if (local === "request_status") requestId = String(args.requestId);
          else if (
            out?.state === "pending" &&
            typeof out.requestId === "string"
          )
            requestId = out.requestId;
          return response(JSON.stringify(out));
        }
        const data = await loadConfig(db, profile.id, i.id);
        const [fresh, subject] = await Promise.all([
          getItem(i.id),
          identity(p),
        ]);
        if (
          !data.enabled ||
          data.alias !== args.connection ||
          fresh?.status !== "live" ||
          fresh.time !== i.time ||
          !permits(subject, i, local, profile.id)
        )
          throw new Problem("配置或授权已变更");
        environment = data.alias;
        const output = JSON.stringify(
          await execute(i.ns, data, local, args, signal),
        );
        if (Buffer.byteLength(output) > 1048576)
          throw new Problem("结果过大，请缩小查询范围");
        return response(output);
      }
      if (i.mode === "node") {
        const permit = async () => {
          const [fresh, subject] = await Promise.all([
            getItem(i.id),
            identity(p),
          ]);
          if (
            !space.enabled ||
            fresh?.status !== "live" ||
            fresh.time !== i.time ||
            !permits(subject, i, local)
          )
            throw new Problem("配置或授权已变更");
        };
        await permit();
        environment = i.offer!.alias;
        const result = await nodes.call(i, local, args, signal, permit);
        await permit();
        return response(JSON.stringify(result));
      }
      if (i.mode === "builtin") {
        if (i.ns !== "alidns" || !isDeepStrictEqual(i.defs, dnsTools))
          throw new Problem("内置服务定义已变化，请联系管理员");
        const permit = async () => {
          const [fresh, subject] = await Promise.all([
            getItem(i.id),
            identity(p),
          ]);
          if (
            fresh?.status !== "live" ||
            fresh.time !== i.time ||
            !permits(subject, i, local)
          )
            throw new Problem("配置或授权已变更");
        };
        await permit();
        const output = await dnsCall(
          name.slice(i.ns.length + 2),
          args,
          JSON.stringify([p.key, p.digest || "console", i.id, i.time]),
          alicloud(await readKey()),
          permit,
          signal,
        );
        return response(JSON.stringify(output, null, 2));
      }
      const result = await via(
        i,
        async (c) => {
          const current = await discover(c, i.ns);
          if (!isDeepStrictEqual(current, i.defs)) {
            await db.query(
              "update resources set doc=jsonb_set(doc,'{status}','\"error\"') where id=$1 and doc=$2::jsonb",
              [i.id, i],
            );
            throw new Problem("工具清单已变化，请管理员重新审核");
          }
          const [fresh, subject] = await Promise.all([
            getItem(i.id),
            identity(p),
          ]);
          if (
            !permits(subject, i, local) ||
            fresh?.status !== "live" ||
            fresh.time !== i.time
          )
            throw new Problem("配置或授权已变更");
          return c.callTool(
            { name: name.slice(i.ns.length + 2), arguments: args },
            { timeout: 26000, signal },
          );
        },
        signal,
        await loadBindings(db, i),
      );
      if (!("content" in result) || !Array.isArray(result.content))
        throw new Problem("暂不支持多轮上游请求");
      if (JSON.stringify(result).length > 2097152)
        throw new Problem("返回结果过大");
      if (result.isError) error = "上游工具返回错误";
      return {
        content: result.content,
        isError: !!result.isError,
        ...(result.structuredContent
          ? { structuredContent: result.structuredContent }
          : {}),
      };
    } catch (e) {
      error =
        e instanceof Problem || e instanceof DnsProblem
          ? e.message
          : "工具执行失败";
      return response(error, true);
    } finally {
      running--;
      await db
        .query("insert into calls(doc) values($1)", [
          {
            id: id(),
            time,
            service,
            version,
            agent,
            source: p.digest ? "agent" : "console",
            ...(requestId ? { requestId } : {}),
            // 管理台试调没有令牌摘要，保留日志但不计入外部 Agent 活动。
            ...(p.digest ? { agentId: p.key } : {}),
            environment,
            tool: name.slice(0, 80),
            error,
            ms: Date.now() - time,
          },
        ])
        .catch(() => console.error("log write failed"));
    }
  }
  admin.post("/test", async (req, res) => {
    const d = z
      .object({
        agent: identifier,
        name: z.string().max(64),
        args: z.record(z.string(), z.unknown()),
      })
      .parse(req.body);
    res.json(await call({ key: d.agent }, d.name, d.args));
  });
  app.all(
    prefix + "/mcp",
    rateLimit({ limit: 360, windowMs: 60000 }),
    async (req, res) => {
      const token = req.headers.authorization?.match(
        /^Bearer (rh_[a-f0-9]{64})$/i,
      )?.[1];
      const digest = token ? hash(token) : "";
      const auth =
        digest &&
        // 仅记录令牌有效的网关请求。握手、发现工具也算访问，不能据此推断长连接在线。
        (await first(
          "update agents set last_seen=clock_timestamp() where (token=$1 or (old_token=$1 and grace_until>now())) and expires>now() returning id",
          [digest],
        ));
      if (!auth) {
        res.set("WWW-Authenticate", 'Bearer realm="RelayHub"');
        return res.sendStatus(401);
      }
      const p = { key: auth.id, digest };
      const handler = createMcpHandler(() => {
        const s = new Server(
          { name: "relayhub", version: "2.1.0" },
          { capabilities: { tools: {} } },
        );
        s.setRequestHandler("tools/list", async (request) => {
          const { tools } = await catalog(p);
          const offset = Number(request.params?.cursor || 0);
          if (!Number.isSafeInteger(offset) || offset < 0)
            throw Error("Invalid cursor");
          return {
            tools: tools.slice(offset, offset + 50),
            ...(offset + 50 < tools.length
              ? { nextCursor: String(offset + 50) }
              : {}),
          };
        });
        s.setRequestHandler("tools/call", async (request, ctx) =>
          call(
            p,
            request.params.name,
            request.params.arguments || {},
            ctx.mcpReq.signal,
          ),
        );
        return s;
      });
      await toNodeHandler(handler)(req, res);
    },
  );
  setInterval(() => {
    db.query(
      "delete from calls where created < now() - make_interval(days => $1::int)",
      [callLogDays],
    ).catch(() => console.error("Call log cleanup failed"));
  }, 3600000).unref();
}
app.use(express.static("dist", { cacheControl: false, dotfiles: "ignore" }));
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) {
    res.end();
    return;
  }
  const bad =
    err instanceof Problem ||
    err instanceof DnsProblem ||
    err instanceof z.ZodError ||
    err.status === 400 ||
    err instanceof SyntaxError ||
    err instanceof TypeError;
  const message =
    err instanceof Problem || err instanceof DnsProblem
      ? err.message
      : err.code === "23505"
        ? "名称或标识重复"
        : err.status === 413
          ? "提交内容超过限制"
          : bad
            ? "提交的信息无效，请检查后重试"
            : "服务器处理失败";
  console.warn("request failed", err.name, err.code || "");
  res
    .status(
      err.status === 413 ? 413 : err.code === "23505" ? 409 : bad ? 400 : 500,
    )
    .json({ error: message });
});
const server = app.listen(8080, "0.0.0.0", () => console.log("RelayHub ready"));
server.requestTimeout = 240000;
process.on("SIGTERM", () => {
  server.close(() => {
    void pool.end();
  });
});
