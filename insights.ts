import type pg from "pg";
import type { Router } from "express";
import { z } from "zod";
import { statfs } from "node:fs/promises";
import { loadavg, freemem, totalmem } from "node:os";
import { Problem } from "./providers.ts";

const instant = z.coerce.number().int().min(0).max(8640000000000000);
const filter = z.string().trim().max(128).default("");
const filters = z.object({
  page: z.coerce.number().int().min(1).max(10000000).default(1),
  from: instant.optional(),
  to: instant.optional(),
  q: filter,
  agent: filter,
  service: filter,
  environment: filter,
  tool: filter,
  status: z.enum(["all", "ok", "error"]).default("all"),
  source: z.enum(["all", "agent", "console"]).default("all"),
});

// 审批结果与工具调用是否成功分开显示，已过期的申请不能继续标记为待确认。
export const callDetail = `select c.doc,case when r.status='pending' and r.expires<=now() then 'expired' when r.status='running' and r.expires<now()-interval '2 minutes' then 'unknown' else r.status end as approval
from calls c left join op_requests r on r.id=c.doc->>'requestId'`;
export function mountInsights(admin: Router, db: pg.Pool) {
  admin.get("/calls", async (req, res) => {
    const f = filters.parse(req.query);
    if (f.from !== undefined && f.to !== undefined && f.from >= f.to)
      throw new Problem("结束时间应晚于开始时间");
    const args: unknown[] = [],
      conditions = ["true"];
    const bind = (v: unknown) => "$" + args.push(v);
    if (f.from !== undefined)
      conditions.push(`(c.doc->>'time')::bigint>=${bind(f.from)}`);
    if (f.to !== undefined)
      conditions.push(`(c.doc->>'time')::bigint<${bind(f.to)}`);
    if (f.status !== "all")
      conditions.push(
        "coalesce(c.doc->>'error','')" +
          (f.status === "ok" ? "=" : "<>") +
          "''",
      );
    if (f.source !== "all")
      conditions.push(
        "coalesce(c.doc->>'source',case when c.doc ? 'agentId' then 'agent' end)=" +
          bind(f.source),
      );
    // 按字面量匹配。字段名固定，查询文本不进入 SQL 结构。
    for (const key of ["agent", "service", "environment", "tool"] as const) {
      if (f[key])
        conditions.push(
          `strpos(lower(c.doc->>'${key}'),lower(${bind(f[key])}))>0`,
        );
    }
    if (f.q)
      conditions.push(
        `strpos(lower(concat_ws(' ',c.doc->>'id',c.doc->>'requestId',c.doc->>'tool',c.doc->>'agent',c.doc->>'environment',c.doc->>'service',c.doc->>'error')),lower(${bind(f.q)}))>0`,
      );
    const where = " where " + conditions.join(" and ");
    const size = 20;
    const total = (
      await db.query("select count(*)::int as n from calls c" + where, args)
    ).rows[0].n;
    const page = Math.min(f.page, Math.max(1, Math.ceil(total / size)));
    const rows = (
      await db.query(
        callDetail +
          where +
          " order by c.seq desc limit " +
          bind(size) +
          " offset " +
          bind((page - 1) * size),
        args,
      )
    ).rows;
    res.json({
      total,
      page,
      size,
      rows: rows.map(({ doc, approval }) => ({ ...doc, approval })),
    });
  });

  admin.get("/overview", async (req, res) => {
    // 浏览器传入当地每个小时或自然日的起止时刻，跨夏令时也能对齐日期。
    const bounds = z
      .array(instant)
      .min(2)
      .max(32)
      .parse(String(req.query.bounds).split(","));
    const end = bounds.at(-1)!;
    if (
      end - bounds[0] > 32 * 86400000 ||
      bounds.some((t, i) => i && t <= bounds[i - 1])
    )
      throw new Problem("统计时间范围无效");
    const sql = `with samples as materialized (
      select width_bucket((doc->>'time')::bigint,$1::bigint[]) bucket,
        nullif(doc->>'error','') is not null failed,(doc->>'ms')::int ms,
        doc->>'agentId' aid,doc->>'service' service,doc->>'tool' tool,seq
      from calls where (doc->>'time')::bigint >= $2 and (doc->>'time')::bigint < $3
    ), series as (
      select bucket,count(*)::int n,count(*) filter(where failed)::int errors from samples group by bucket
    ), ranked as (
      (select 'agent' as kind,c.doc->>'agent' as name,a.n
       from (select max(seq) as recent,count(*)::int n from samples where aid is not null
         group by aid order by n desc,recent desc limit 5) a join calls c on c.seq=a.recent)
      union all
      (select 'service',service,count(*)::int n from samples where service<>'' and service not in ('RelayHub','Skills') and left(tool,5)<>'hub__' group by service order by n desc,service limit 5)
      union all
      (select 'tool',tool,count(*)::int n from samples group by tool order by n desc,tool limit 5)
    )
    select count(*)::int total,count(*) filter(where failed)::int errors,count(distinct aid)::int active,
      round(avg(ms))::int average,percentile_disc(0.95) within group(order by ms) p95,
      (select json_agg(series) from series) series,(select json_agg(ranked order by n desc,name) from ranked) ranks from samples`;
    const data = (await db.query(sql, [bounds, bounds[0], end])).rows[0];
    const volume = await statfs("/store").catch(() => null);
    res.json({
      ...data,
      system: {
        load: loadavg()[0],
        free: freemem(),
        total: totalmem(),
        disk: volume
          ? {
              free: volume.bavail * volume.bsize,
              total: volume.blocks * volume.bsize,
            }
          : null,
      },
    });
  });
}
