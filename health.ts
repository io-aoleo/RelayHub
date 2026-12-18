import type { Request, Router } from "express";
import type pg from "pg";
import { rateLimit } from "express-rate-limit";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { alicloud, checkZones, readKey } from "./alidns.ts";
import { loadConfig } from "./connections.ts";
import { loadBindings } from "./bindings.ts";
import { connector, execute } from "./drivers.ts";
import { discover, id, Problem, via, type Item } from "./providers.ts";

type Change = (
  req: Request,
  target: string,
  fn: (c: pg.PoolClient) => Promise<unknown>,
) => Promise<void>;
const identifier = z.string().regex(/^[a-f0-9]{32}$/);
const target = z.object({
  resource: identifier,
  profile: identifier.optional(),
});
const settings = target.extend({
  minutes: z.number().refine((n) => [0, 5, 15, 30, 60].includes(n)),
  threshold: z.number().int().min(1).max(5),
});

export async function mountHealth(
  admin: Router,
  db: pg.Pool,
  change: Change,
  snapshot: () => Promise<unknown>,
  getItem: (key: string) => Promise<Item | undefined>,
  active: () => boolean,
  nodeCall: (i: Item, tool: string, args: unknown) => Promise<unknown>,
) {
  await db.query(`create table if not exists service_checks(
    target text primary key,resource text not null references resources(id) on delete cascade,
    profile text references connections(id) on delete cascade, revision text not null,
    minutes int not null default 0,threshold int not null default 2,failures int not null default 0,
    checked timestamptz,passed timestamptz,ms int,error text not null default ''
  )`);
  async function validate(resource: string, profile?: string) {
    const item = await getItem(resource);
    if (!item || item.kind !== "service" || item.status !== "live")
      throw new Problem("请先启用服务");
    if (connector(item)) {
      if (
        item.ns === "xhs" ||
        !profile ||
        !(
          await db.query(
            "select 1 from connections where id=$1 and resource=$2 and enabled",
            [profile, resource],
          )
        ).rowCount
      )
        throw new Problem("请选择可用的连接");
    } else if (profile || (item.mode === "builtin" && item.ns !== "alidns"))
      throw new Problem("不支持检查此目标");
    return item;
  }
  admin.post("/checks/settings", async (req, res) => {
    const { resource, profile, minutes, threshold } = settings.parse(req.body);
    const key = profile || resource;
    await change(req, key, async (c) => {
      if (minutes) await validate(resource, profile);
      else if (
        !(
          await c.query(
            "select 1 from service_checks where target=$1 and resource=$2",
            [key, resource],
          )
        ).rowCount
      )
        await validate(resource, profile);
      await c.query(
        `insert into service_checks(target,resource,profile,revision,minutes,threshold)values($1,$2,$3,$4,$5,$6)
        on conflict(target) do update set minutes=excluded.minutes,threshold=excluded.threshold,revision=excluded.revision`,
        [key, resource, profile ?? null, id(), minutes, threshold],
      );
    });
    res.json(await snapshot());
  });
  let busy = false;
  async function run(resource: string, profile?: string, scheduled?: string) {
    // 串行检查，避免探测任务占满托管运行槽。网络请求期间不持有数据库事务。
    if (busy) throw new Problem("已有检查进行中，请稍后再试");
    busy = true;
    try {
      const key = profile || resource;
      const item = await validate(resource, profile);
      if (!scheduled)
        await db.query(
          `insert into service_checks(target,resource,profile,revision)
        select $1,$2,$3,$4 where exists(select 1 from resources where id=$2 and doc=$5)
        on conflict(target) do nothing`,
          [key, resource, profile ?? null, id(), item],
        );
      const row = (
        await db.query(
          "select revision from service_checks where target=$1 and resource=$2",
          [key, resource],
        )
      ).rows[0];
      if (!row || (scheduled && row.revision !== scheduled)) return;
      const start = Date.now();
      let error = "";
      try {
        if (connector(item)) {
          const data = await loadConfig(db, profile!, resource);
          if (!data.enabled) return;
          await execute(item.ns, data, "test", {});
        } else if (item.mode === "node") await nodeCall(item, "test", {});
        else if (item.mode === "builtin") {
          await checkZones(alicloud(await readKey()));
        } else {
          const defs = await via(
            item,
            (c) => discover(c, item.ns),
            undefined,
            await loadBindings(db, item),
          );
          if (!isDeepStrictEqual(defs, item.defs))
            error = "工具清单已变化，请复核定义";
        }
      } catch (e) {
        // 上游错误可能带有请求信息，仅记录可公开的排查提示。
        error =
          e instanceof Problem ? e.message : "检查失败，请核对网络、入口和凭据";
      }
      // 忽略检查过程中被替换的连接或服务，避免将旧结果计入新版本。
      await db.query(
        `update service_checks set checked=now(),passed=case when $3='' then now() else passed end,
        failures=case when $3='' then 0 else failures+1 end,ms=$4,error=$3
        where target=$1 and revision=$2 and exists(select 1 from resources where id=$5 and doc=$6)`,
        [key, row.revision, error, Date.now() - start, resource, item],
      );
    } finally {
      busy = false;
    }
  }
  admin.post(
    "/checks/run",
    rateLimit({ limit: 30, windowMs: 60000 }),
    async (req, res) => {
      const { resource, profile } = target.parse(req.body);
      await run(resource, profile);
      res.json(await snapshot());
    },
  );
  async function tick() {
    if (busy || !active()) return;
    const due = (
      await db.query(`select s.resource,s.profile,s.revision from service_checks s
      join resources r on r.id=s.resource left join connections p on p.id=s.profile
      where s.minutes>0 and r.doc->>'status'='live' and (s.profile is null or p.enabled)
      and (s.checked is null or s.checked<=now()-make_interval(mins=>s.minutes))
      order by s.checked nulls first,s.target limit 1`)
    ).rows[0];
    if (due && !busy)
      await run(due.resource, due.profile ?? undefined, due.revision);
  }
  setInterval(
    () => tick().catch(() => console.warn("Health check deferred")),
    5000,
  ).unref();
  return async () =>
    (
      await db.query(
        "select target,resource,profile,minutes,threshold,failures,checked,passed,ms,error from service_checks order by target",
      )
    ).rows;
}
