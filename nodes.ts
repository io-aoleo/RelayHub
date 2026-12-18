import express from "express";
import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import type { Request, Router } from "express";
import type pg from "pg";
import { rateLimit } from "express-rate-limit";
import { isDeepStrictEqual } from "node:util";
import { id, type Item, Problem } from "./providers.ts";
import { offerSchema, definitions, type Offer } from "./node-policy.ts";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
type Change = (
  req: Request,
  target: string,
  fn: (c: pg.PoolClient) => Promise<unknown>,
) => Promise<void>;
const identifier = z.string().regex(/^[0-9a-f]{32}$/);
const offers = z
  .array(offerSchema)
  .max(48)
  .refine((rows) => new Set(rows.map((x) => x.alias)).size === rows.length);
type Task = {
  node: string;
  resource: string;
  sent: boolean;
  permit?: () => Promise<void>;
  offer: Offer;
  tool: string;
  args: unknown;
  finish: (error?: string, result?: unknown) => void;
};

export async function mountNodes(
  app: Router,
  admin: Router,
  db: pg.Pool,
  prefix: string,
  change: Change,
  snapshot: () => Promise<unknown>,
  enabled: () => boolean,
) {
  await db.query(
    `create table if not exists execution_nodes(id text primary key,name text unique not null,digest text not null unique,seen timestamptz,offers jsonb not null default '[]')`,
  );
  const queue = new Map<string, Task>();
  const auth = async (req: Request) => {
    const token = req
      .get("authorization")
      ?.match(/^Bearer (rn_[0-9a-f]{64})$/)?.[1];
    if (!token) return;
    return (
      await db.query("select id from execution_nodes where digest=$1", [
        digest(token),
      ])
    ).rows[0]?.id;
  };
  // 节点主动轮询，不监听公网端口。一次只返回一项，已下发任务不重放。
  app.use(prefix + "/node", express.json({ limit: "800kb" }));
  const limit = rateLimit({ limit: 240, windowMs: 60000 });
  app.post(prefix + "/node/poll", limit, async (req, res) => {
    const node = await auth(req);
    if (!node) return res.sendStatus(401);
    const available = offers.parse(req.body.offers);
    await db.query(
      "update execution_nodes set seen=now(),offers=$2 where id=$1 and (seen is null or seen<now()-interval '12 seconds' or offers<>$2)",
      [node, JSON.stringify(available)],
    );
    for (const [key, job] of queue) {
      if (job.node !== node || job.sent) continue;
      if (!available.some((x) => isDeepStrictEqual(x, job.offer))) {
        job.finish("节点连接已变更，请重新发布");
        continue;
      }
      if (
        !enabled() ||
        !(
          await db.query(
            "select 1 from execution_nodes n,resources r where n.id=$1 and r.id=$2 and r.doc->>'status'='live' and r.doc->>'nodeId'=n.id",
            [node, job.resource],
          )
        ).rowCount
      ) {
        job.finish("节点或服务不可用");
        continue;
      }
      // 等待节点轮询期间，管理员可能收回 Agent 的授权或令牌。
      try {
        await job.permit?.();
      } catch {
        job.finish("配置或授权已变更");
        continue;
      }
      if (job.sent || !queue.has(key) || !enabled()) continue;
      job.sent = true;
      return res.json({
        job: { id: key, offer: job.offer, tool: job.tool, args: job.args },
      });
    }
    res.json({ job: null });
  });
  app.post(prefix + "/node/result", limit, async (req, res) => {
    const node = await auth(req);
    if (!node) return res.sendStatus(401);
    const key = identifier.parse(req.body.id),
      job = queue.get(key);
    if (!job || job.node !== node || !job.sent) return res.sendStatus(410);
    if (req.body.ok === true && req.body.result !== undefined)
      job.finish(undefined, req.body.result);
    else if (job.offer.kind === "ssh" && job.tool.startsWith("file_")) {
      // 仅使用固定错误码，不把节点的原始异常、文件内容或连接信息带入调用日志。
      const reasons = new Map([
        ["exists", "同名文件已存在。核对原文后可传 replace=true 直接替换"],
        ["missing", "专用目录中没有该文件"],
        ["changed", "写入期间文件已变化，请重新读取"],
        ["limit", "单个文件最多 24000 字符且不超过 32 KiB"],
        ["sensitive", "请勿在专用目录中存放凭据"],
        ["invalid", "请检查专用目录、文件名和 UTF-8 文本格式"],
      ]);
      job.finish(
        reasons.get(req.body.reason) ||
          (job.tool === "file_write"
            ? "未确认写入结果，请先读取核对，不要盲目重试"
            : "节点文件操作失败，请检查工作目录"),
      );
    } else job.finish("节点执行失败，请核对本地连接和工具权限");
    res.json({ ok: true });
  });
  admin.post("/nodes", async (req, res) => {
    const name = z.string().trim().min(1).max(40).parse(req.body.name),
      secret = "rn_" + randomBytes(32).toString("hex"),
      key = id();
    await change(req, key, (c) =>
      c.query("insert into execution_nodes(id,name,digest) values($1,$2,$3)", [
        key,
        name,
        digest(secret),
      ]),
    );
    res.json({ ...((await snapshot()) as object), secret });
  });
  admin.post("/nodes/:id/publish", async (req, res) => {
    const node = identifier.parse(req.params.id),
      key = id(),
      ns = z
        .string()
        .max(24)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
        .refine((x) => x !== "hub")
        .parse(req.body.ns);
    await change(req, node, async (c) => {
      const row = (
        await c.query(
          "select name,offers from execution_nodes where id=$1 and seen>now()-interval '45 seconds'",
          [node],
        )
      ).rows[0];
      const offer = offerSchema.parse(req.body.offer);
      if (!row || !row.offers.some((o: Offer) => isDeepStrictEqual(o, offer)))
        throw new Problem("节点离线或连接已变更");
      const doc: Item = {
        id: key,
        ns,
        name: offer.label,
        kind: "service",
        key: offer.kind,
        mode: "node",
        nodeId: node,
        offer,
        desc:
          row.name +
          " · " +
          offer.kind +
          " · " +
          offer.alias +
          (offer.tools.includes("file_write")
            ? "（专用目录直接读写）"
            : "（内网只读）"),
        time: Date.now(),
        ver: "1.0",
        status: "live",
        defs: definitions(offer),
        tools: offer.tools,
      };
      await c.query("insert into resources(id,doc) values($1,$2)", [key, doc]);
    });
    res.json(await snapshot());
  });
  admin.delete("/nodes/:id", async (req, res) => {
    const node = identifier.parse(req.params.id);
    await change(req, node, async (c) => {
      if (
        (
          await c.query("select 1 from resources where doc->>'nodeId'=$1", [
            node,
          ])
        ).rowCount
      )
        throw new Problem("请先移除该节点已发布的服务");
      await c.query("delete from execution_nodes where id=$1", [node]);
    });
    for (const t of queue.values()) if (t.node === node) t.finish("节点已移除");
    res.json(await snapshot());
  });
  return {
    state: async () =>
      (
        await db.query(
          "select id,name,seen,offers from execution_nodes order by name",
        )
      ).rows,
    async call(
      i: Item,
      tool: string,
      args: unknown,
      signal?: AbortSignal,
      permit?: () => Promise<void>,
    ) {
      const offer = offerSchema.parse(i.offer);
      if (
        !enabled() ||
        !i.nodeId ||
        !(tool === "test" || offer.tools.includes(tool)) ||
        !isDeepStrictEqual(definitions(offer), i.defs)
      )
        throw new Problem("节点工具配置已变更");
      const row = (
        await db.query(
          "select offers from execution_nodes where id=$1 and seen>now()-interval '45 seconds'",
          [i.nodeId],
        )
      ).rows[0];
      if (!row || !row.offers.some((o: Offer) => isDeepStrictEqual(o, offer)))
        throw new Problem("节点离线或连接已变更");
      if (queue.size >= 12) throw new Problem("节点任务繁忙");
      signal?.throwIfAborted();
      const key = id();
      return new Promise<unknown>((resolve, reject) => {
        const timeout = setTimeout(
          () =>
            finish(
              tool === "file_write" && queue.get(key)?.sent
                ? "节点响应超时，写入结果未知，请先读取核对"
                : "节点响应超时",
            ),
          22000,
        );
        const abort = () => finish("节点调用已取消");
        function finish(error?: string, result?: unknown) {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          queue.delete(key);
          if (error) reject(new Problem(error));
          else resolve(result);
        }
        queue.set(key, {
          node: i.nodeId!,
          resource: i.id,
          sent: false,
          permit,
          offer,
          tool,
          args,
          finish,
        });
        signal?.addEventListener("abort", abort, { once: true });
      });
    },
  };
}
