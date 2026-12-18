import { type Network, networkOf } from "./network.ts";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import type { Router, Request } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import { id, Problem, type Item } from "./providers.ts";
import {
  checkAddress,
  kinds,
  connector,
  defaults,
  config,
  endpoint,
  fingerprint,
  execute,
  type Kind,
  type Config,
} from "./drivers.ts";

export type Profile = {
  id: string;
  resource: string;
  alias: string;
  label: string;
  network: Network;
  enabled: boolean;
  operations: boolean;
};
export const profiles = async (
  db: pg.Pool | pg.PoolClient,
): Promise<Profile[]> =>
  (
    await db.query(
      "select id,resource,alias,label,network,enabled,exists(select 1 from host_keys k where k.profile=connections.id and k.active) as operations from connections order by alias",
    )
  ).rows;
export async function provision(db: pg.Pool) {
  const c = await db.connect();
  try {
    await c.query(`begin;
 ALTER TABLE agents ADD COLUMN IF NOT EXISTS scope jsonb not null default '{}';
 ALTER TABLE agents ADD COLUMN IF NOT EXISTS lazy boolean not null default false;
 CREATE TABLE IF NOT EXISTS connections(id text PRIMARY KEY,resource text NOT NULL REFERENCES resources(id) ON DELETE CASCADE,alias text NOT NULL,label text NOT NULL,network text NOT NULL CHECK(network IN ('private','public')),enabled boolean NOT NULL,encrypted bytea NOT NULL,UNIQUE(resource,alias));
 CREATE TABLE IF NOT EXISTS host_keys(profile text PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,encrypted bytea not null,xhs boolean not null default false,active boolean not null default false);
 CREATE TABLE IF NOT EXISTS op_requests(id text PRIMARY KEY, agent text not null,owner_name text not null,profile text not null, resource text not null, alias text not null, tool text not null, status text not null DEFAULT 'pending', payload bytea, message text not null DEFAULT '', created timestamptz default now(),expires timestamptz default now()+interval '10 minutes');
 CREATE INDEX IF NOT EXISTS op_timeline ON op_requests(created DESC);
 CREATE TABLE IF NOT EXISTS migrations(name text PRIMARY KEY);`);
    if (
      (
        await c.query(
          "insert into migrations values('connectors-1') on conflict do nothing",
        )
      ).rowCount
    ) {
      for (const ns of kinds) {
        const key = id(),
          d = defaults[ns];
        const i: Item = {
          id: key,
          kind: "service",
          key: ns,
          mode: "builtin",
          ns,
          ...d,
          ver: "1.0.0",
          time: Date.now(),
          status: "live",
          tools: d.defs.map((t) => t.name),
        };
        await c.query(
          "insert into resources values($1,$2) on conflict do nothing",
          [key, i],
        );
      }
      await c.query("update hub set rev=rev+1");
    }
    if (
      (
        await c.query(
          "insert into migrations values('ops-xhs-1') on conflict do nothing",
        )
      ).rowCount
    ) {
      const ssh = (
        await c.query(
          "select doc from resources where doc->>'mode'='builtin' and doc->>'ns'='ssh'",
        )
      ).rows[0]?.doc;
      if (ssh) {
        const def = defaults.ssh;
        await c.query("update resources set doc=$2 where id=$1", [
          ssh.id,
          {
            ...ssh,
            ...def,
            guide: ssh.guide?.includes("仅支持固定的只读命令")
              ? def.guide
              : ssh.guide || def.guide,
            tools: def.defs.map((t) => t.name),
            ver: "1.2.0",
            time: Date.now(),
          },
        ]);
      }
      const key = id(),
        d = defaults.xhs;
      await c.query(
        "insert into resources values($1,$2) on conflict do nothing",
        [
          key,
          {
            id: key,
            kind: "service",
            key: "xhs",
            mode: "builtin",
            ns: "xhs",
            ...d,
            ver: "1.0.0",
            time: Date.now(),
            status: "live",
            tools: d.defs.map((t) => t.name),
          },
        ],
      );
      await c.query("update hub set rev=rev+1");
    }
    if (
      (
        await c.query(
          "insert into migrations values('db-writes-1') on conflict do nothing",
        )
      ).rowCount
    ) {
      for (const ns of ["mysql", "redis"] as const) {
        const row = (
          await c.query(
            "select doc from resources where doc->>'mode'='builtin' and doc->>'ns'=$1 for update",
            [ns],
          )
        ).rows[0]?.doc;
        if (!row) continue;
        const def = defaults[ns];
        const previousGuide =
          ns === "mysql"
            ? "先用 list_tables 和 describe_table 确认表结构，再用 select_rows 选取必要的列。where 为等值条件对象，多项按 AND 组合。默认返回 10 行，最多 50 行。请勿读取敏感字段。"
            : "使用 scan 查找允许范围内的键。返回的 cursor 为 0 时本轮结束。优先用 type 和 ttl 检查，get 只读取字符串的前 16 KiB。请勿读取敏感数据。";
        await c.query("update resources set doc=$2 where id=$1", [
          row.id,
          {
            ...row,
            ...def,
            guide:
              row.guide && row.guide !== previousGuide ? row.guide : def.guide,
            tools: def.defs.map((t) => t.name),
            ver: "1.3.0",
            time: Date.now(),
          },
        ]);
      }
      await c.query("update hub set rev=rev+1");
    }
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
async function master() {
  const key = await readFile(
    process.env.CONNECTION_KEY_FILE || "/run/relayhub-connections/key",
  ).catch(() => null);
  if (key?.length !== 32)
    throw new Problem("连接加密密钥不可用，请检查服务器配置");
  return key;
}
export async function seal(key: string, resource: string, data: unknown) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", await master(), iv);
  cipher.setAAD(Buffer.from(resource + ":" + key));
  const body = Buffer.concat([
    cipher.update(JSON.stringify(data), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
export async function unseal(key: string, resource: string, buf: Buffer) {
  const dec = createDecipheriv(
    "aes-256-gcm",
    await master(),
    buf.subarray(0, 12),
  );
  dec.setAAD(Buffer.from(resource + ":" + key));
  dec.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([dec.update(buf.subarray(28)), dec.final()]).toString(),
  );
}
export async function loadConfig(
  db: pg.Pool,
  key: string,
  resource: string,
): Promise<Config> {
  const row = (
    await db.query("select * from connections where id=$1 and resource=$2", [
      key,
      resource,
    ])
  ).rows[0];
  if (!row) throw new Problem("连接不存在或已变更");
  const buf: Buffer = row.encrypted;
  const dec = createDecipheriv(
    "aes-256-gcm",
    await master(),
    buf.subarray(0, 12),
  );
  dec.setAAD(Buffer.from(resource + ":" + key));
  dec.setAuthTag(buf.subarray(12, 28));
  try {
    const data = config.parse(
      JSON.parse(
        Buffer.concat([dec.update(buf.subarray(28)), dec.final()]).toString(),
      ),
    );
    if (
      data.alias !== row.alias ||
      data.enabled !== row.enabled ||
      data.label !== row.label ||
      networkOf(data.host) !== row.network
    )
      throw new Error();
    return data;
  } catch {
    throw new Problem("无法验证连接配置，请检查服务器密钥");
  }
}
function target(c: Config) {
  return JSON.stringify([
    c.host,
    c.port,
    c.username,
    c.auth,
    c.fingerprint,
    c.tls,
    c.tlsName,
    c.database,
    c.prefix,
    c.alias,
  ]);
}
export function prepare(ns: Kind, d: Config, old?: Config) {
  checkAddress(d.host);
  const ssh = ns === "ssh",
    redis = ns === "redis";
  if (ssh || !d.tls || !isIP(d.host)) d.tlsName = "";
  if (!redis && !d.username) throw new Problem("请填写登录账号");
  if ((d.auth === "none" && !redis) || (d.auth === "key" && !ssh))
    throw new Problem("认证方式无效");
  if (ssh) {
    if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(d.fingerprint))
      throw new Problem("请核实并填写主机的 SHA256 指纹");
    d.database = "";
    d.tls = false;
  } else {
    d.fingerprint = "";
    if (
      d.tls &&
      isIP(d.host) &&
      (!/^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]*$/.test(d.tlsName) ||
        isIP(d.tlsName))
    )
      throw new Problem("使用 IP 并启用 TLS 时，请填写用于证书校验的域名");
    if (
      redis
        ? !/^(0|[1-9][0-9]{0,3})$/.test(d.database)
        : !/^[\p{L}0-9_$-]+$/u.test(d.database)
    )
      throw new Problem("数据库名称或编号无效");
  }
  if (!redis) d.prefix = "";
  if (d.auth === "none") d.username = "";
  const changed = !!old && target(d) !== target(old);
  const prior = changed ? undefined : old;
  if (d.auth === "key") {
    d.password = "";
    if (!d.privateKey) {
      d.privateKey = prior?.privateKey || "";
      d.passphrase = d.passphrase || prior?.passphrase || "";
    }
    if (!d.privateKey)
      throw new Problem("请提供私钥，变更连接目标后需重新填写");
  } else {
    d.privateKey = "";
    d.passphrase = "";
    if (d.auth === "none") d.password = "";
    else if (!d.password) {
      if (!prior?.password)
        throw new Problem("请提供密码，变更连接目标后需重新填写");
      d.password = prior.password;
    }
  }
  return changed;
}
// Remove the specific environment from every grant, retaining other environments.
export async function remove(c: pg.PoolClient, resource: string, key: string) {
  await c.query("delete from connections where resource=$1 and id=$2", [
    resource,
    key,
  ]);
  const rows = await c.query(
    "select id,scope,grants from agents where $1=any(grants)",
    [resource],
  );
  for (const a of rows.rows) {
    const env = a.scope[resource]?.environments;
    if (!env?.[key]) continue;
    delete env[key];
    if (!Object.keys(env).length) {
      delete a.scope[resource];
      a.grants = a.grants.filter((v: string) => v !== resource);
    }
    await c.query("update agents set scope=$2,grants=$3 where id=$1", [
      a.id,
      a.scope,
      a.grants,
    ]);
  }
}
type Change = (
  req: Request,
  target: string,
  fn: (c: pg.PoolClient) => Promise<unknown>,
) => Promise<void>;
export function mountConnections(
  admin: Router,
  db: pg.Pool,
  change: Change,
  snapshot: () => Promise<any>,
  getItem: (key: string) => Promise<Item | undefined>,
) {
  const identifier = z.string().regex(/^[a-f0-9]{32}$/);
  const limit = rateLimit({ limit: 30, windowMs: 60000 });
  admin.post("/profiles/fingerprint", limit, async (req, res) => {
    res.json({
      fingerprint: await fingerprint(endpoint.strict().parse(req.body)),
    });
  });
  admin.get("/profiles/:resource/:id", async (req, res) => {
    const { password, privateKey, passphrase, ...data } = await loadConfig(
      db,
      identifier.parse(req.params.id),
      identifier.parse(req.params.resource),
    );
    res.json(data);
  });
  admin.post("/profiles/:resource/:action", limit, async (req, res) => {
    const resource = identifier.parse(req.params.resource),
      i = await getItem(resource);
    if (!i || !connector(i) || i.ns === "xhs") throw new Problem("服务不可用");
    const { data, id: oldId } = z
      .object({ data: config, id: identifier.optional() })
      .parse(req.body);
    const old = oldId ? await loadConfig(db, oldId, resource) : undefined;
    const changed = prepare(i.ns, data, old);
    if (req.params.action === "test") {
      await execute(i.ns, data, "test", {});
      res.json({ ok: true });
      return;
    }
    if (req.params.action !== "save") throw new Problem("操作无效");
    const key = oldId && !changed ? oldId : id();
    const encrypted = await seal(key, resource, data);
    await change(req, key, async (c) => {
      if (changed) await remove(c, resource, oldId!);
      // 同一目标更新凭据后保留检查计划，并丢弃基于旧凭据的结果。
      if (oldId && !changed)
        await c.query(
          "update service_checks set revision=$2,checked=null,passed=null,ms=null,failures=0,error='' where profile=$1",
          [key, id()],
        );
      await c.query(
        `insert into connections(id,resource,alias,label,enabled,encrypted,network) values($1,$2,$3,$4,$5,$6,$7) on conflict(id) do update set label=excluded.label,enabled=excluded.enabled,encrypted=excluded.encrypted`,
        [
          key,
          resource,
          data.alias,
          data.label,
          data.enabled,
          encrypted,
          networkOf(data.host),
        ],
      );
    });
    res.json({ ...(await snapshot()), review: changed });
  });
  admin.delete("/profiles/:resource/:id", async (req, res) => {
    const key = identifier.parse(req.params.id),
      resource = identifier.parse(req.params.resource);
    const item = await getItem(resource);
    if (!item || item.ns === "xhs")
      throw new Problem("请到小红书账号页管理该账号");
    await change(req, key, (c) => remove(c, resource, key));
    res.json(await snapshot());
  });
}
