import { createHmac } from "node:crypto";
import type { Request, Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import { Problem, id } from "./providers.ts";
import { seal, unseal } from "./connections.ts";
type Change = (
  req: Request,
  target: string,
  fn: (c: pg.PoolClient) => Promise<unknown>,
) => Promise<void>;
const config = z.object({
  webhook: z
    .string()
    .regex(
      /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{20,100}$/,
    ),
  key: z.string().max(256).optional(),
});
const source = z.object({
  repo: z
    .string()
    .trim()
    .regex(
      /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}\/?$/,
    ),
  ref: z
    .string()
    .trim()
    .max(128)
    .regex(/^[\w./-]+$/)
    .refine((x) => !x.includes("..") && x !== ".")
    .default("HEAD"),
});

export async function integrations(
  admin: Router,
  db: pg.Pool,
  origin: URL,
  change: Change,
  snapshot: () => Promise<unknown>,
) {
  await db.query(
    "create table if not exists notifications(singleton boolean primary key default true check(singleton),revision text not null,encrypted bytea not null,last_attempt timestamptz,delivered boolean)",
  );
  admin.post("/feishu", async (req, res) => {
    if (req.body.enabled === false) {
      await change(req, "feishu", (c) => c.query("delete from notifications"));
    } else {
      if (origin.protocol !== "https:")
        throw new Problem("请先配置 HTTPS 公网入口");
      const data = config.parse(req.body),
        revision = id(),
        encrypted = await seal(revision, "feishu", data);
      await change(req, "feishu", (c) =>
        c.query(
          `insert into notifications(revision,encrypted) values($1,$2)
         on conflict(singleton) do update set encrypted=$2,revision=$1,last_attempt=null,delivered=null`,
          [revision, encrypted],
        ),
      );
    }
    res.json(await snapshot());
  });
  let fetching = false;
  admin.post(
    "/github",
    rateLimit({ limit: 12, windowMs: 60000 }),
    async (req, res) => {
      const { repo, ref } = source.parse(req.body);
      const path = new URL(repo).pathname
        .replace(/\/$/, "")
        .replace(/\.git$/, "");
      if (!/^\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(path))
        throw new Problem("请填写公开仓库地址");
      if (fetching) throw new Problem("已有仓库正在下载");
      fetching = true;
      try {
        // 固定来源，先解析不可变提交。用户不提供下载 URL、访问令牌或自定义请求头。
        const opts = {
          redirect: "error" as const,
          signal: AbortSignal.timeout(45000),
          headers: { "User-Agent": "RelayHub-import" },
        };
        // 已填写完整提交号时直接取该归档，无需占用匿名 API 的分支查询额度。
        let sha = ref;
        if (!/^[0-9a-f]{40}$/.test(sha)) {
          const meta = await fetch(
            "https://api.github.com/repos" +
              path +
              "/commits/" +
              encodeURIComponent(ref),
            {
              ...opts,
              headers: {
                ...opts.headers,
                Accept: "application/vnd.github.sha",
              },
            },
          );
          if (!meta.ok) throw Error();
          sha = (await meta.text()).trim();
        }
        if (!/^[0-9a-f]{40}$/.test(sha)) throw Error();
        const archive = await fetch(
          "https://codeload.github.com" + path + "/zip/" + sha,
          opts,
        );
        if (!archive.ok || !archive.body) throw Error();
        const limit = 20971520;
        let size = 0;
        res.type("application/zip").set("X-Commit", sha);
        for await (const b of archive.body) {
          size += b.length;
          if (size > limit)
            throw new Problem("仓库压缩包超过 20 MiB，请改为本地打包");
          if (!res.write(b))
            await new Promise<void>((ok, bad) => {
              const cleanup = () => {
                res.off("close", closed);
                res.off("drain", drain);
              };
              const closed = () => {
                  cleanup();
                  bad(Error());
                },
                drain = () => {
                  cleanup();
                  ok();
                };
              if (res.destroyed) return closed();
              res.once("close", closed);
              res.once("drain", drain);
            });
        }
        res.end();
      } catch (e) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        throw e instanceof Problem
          ? e
          : new Problem(
              "无法下载，请检查公开仓库、版本、GitHub 访问或请求限额",
            );
      } finally {
        fetching = false;
      }
    },
  );
  return {
    state: async () =>
      (await db.query("select last_attempt,delivered from notifications"))
        .rows[0] || null,
    // 不发送申请内容、数据库名、参数、主机地址或令牌。推送结果独立于审批状态。
    async notify(requestId: string) {
      const row = (
        await db.query("select revision,encrypted from notifications")
      ).rows[0];
      if (!row) return;
      let delivered = false;
      try {
        const { webhook, key } = config.parse(
          await unseal(row.revision, "feishu", row.encrypted),
        );
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signed = key
          ? {
              timestamp,
              sign: createHmac("sha256", timestamp + "\n" + key).digest(
                "base64",
              ),
            }
          : {};
        const text =
          "RelayHub 有一项操作等待确认\n申请编号 " +
          requestId +
          "\n请在 10 分钟内登录对应工作区核对详情。\n" +
          new URL("/#approvals", origin).href;
        const resp = await fetch(webhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...signed,
            msg_type: "text",
            content: { text },
          }),
          redirect: "error",
          signal: AbortSignal.timeout(5500),
        });
        delivered =
          resp.ok && ((await resp.json()) as { code: number }).code === 0;
      } catch {
        delivered = false;
      }
      await db.query(
        "update notifications set last_attempt=now(),delivered=$1 where revision=$2",
        [delivered, row.revision],
      );
    },
  };
}
