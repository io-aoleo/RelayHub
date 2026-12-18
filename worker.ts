// 独立内网节点。连接配置仅在此机读取，网关只收到工具清单、任务结果和心跳。
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { config, execute, nodeFile } from "./drivers.ts";
import { prepare } from "./connections.ts";
import { definitions, isNodeFile, offerSchema } from "./node-policy.ts";
import { validate } from "./providers.ts";
const settings = z.object({
  gateway: z.string().url(),
  connections: z
    .array(
      z.object({
        kind: z.enum(["mysql", "ssh", "redis"]),
        tools: z.array(z.string()),
        config: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(48),
});
async function start() {
  const { gateway, connections } = settings.parse(
    JSON.parse(await readFile(process.argv[2], "utf8")),
  );
  const url = new URL(gateway);
  const token = process.env.RELAYHUB_NODE_TOKEN;
  if (
    !/^rn_[a-f0-9]{64}$/.test(token || "") ||
    !/^\/(?:w\/[0-9a-f]{32}\/)?mcp$/.test(url.pathname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname)
      ))
  )
    throw Error();
  const records = connections.map(({ kind, tools, config: input }) => {
    const data = config.parse({
      username: "",
      password: "",
      privateKey: "",
      passphrase: "",
      fingerprint: "",
      tls: true,
      prefix: "",
      auth: "password",
      database: "",
      enabled: true,
      ...input,
    });
    if (!data.enabled) throw Error();
    prepare(kind, data);
    // 目标变更后旧服务停止派发，轮换密码不改变连接身份。
    const { password, privateKey, passphrase, ...target } = data;
    const revision = createHash("sha256")
      .update(JSON.stringify(target))
      .digest("hex");
    return {
      data,
      offer: offerSchema.parse({
        kind,
        tools,
        alias: data.alias,
        label: data.label,
        revision,
      }),
    };
  });
  if (new Set(records.map((x) => x.data.alias)).size !== records.length)
    throw Error();
  async function post(path: string, payload: unknown) {
    const r = await fetch(new URL("node/" + path, url), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8500),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (r.status === 401) {
      console.error("节点令牌无效或工作区已停用");
      process.exit(2);
    }
    if (!r.ok) throw Error();
    return (await r.json()) as any;
  }
  console.log("节点已启动，等待网关任务");
  for (;;) {
    try {
      const { job } = await post("poll", {
        offers: records.map((x) => x.offer),
      });
      if (!job) {
        await wait(3000);
        continue;
      }
      const reply: {
        id: string;
        ok: boolean;
        result?: unknown;
        reason?: string;
      } = {
        id: job.id,
        ok: false,
      };
      try {
        const r = records.find((x) => isDeepStrictEqual(x.offer, job.offer));
        if (!r) throw Error();
        if (job.tool !== "test") {
          const def = definitions(r.offer).find((t) => t.name === job.tool);
          if (!def) throw Error();
          validate(def, job.args);
        }
        if (r.offer.kind === "ssh" && isNodeFile(job.tool)) {
          const packet = await nodeFile(r.data, job.tool, job.args);
          if (packet.error) reply.reason = packet.error;
          else if (packet.result !== undefined) {
            reply.ok = true;
            reply.result = packet.result;
          }
        } else {
          const result = await execute(
            r.offer.kind,
            r.data,
            job.tool,
            job.tool === "test"
              ? {}
              : { ...job.args, connection: r.data.alias },
          );
          if (Buffer.byteLength(JSON.stringify(result)) > 700000) throw Error();
          reply.ok = true;
          reply.result = job.tool === "test" ? { ok: true } : result;
        }
      } catch {
        console.warn("任务未完成，请检查工具权限、连接或结果大小");
      }
      await post("result", reply);
    } catch {
      console.warn("网关通信失败，稍后重新连接");
      await wait(10000);
    }
  }
}
start().catch(() => {
  console.error("节点启动失败，请检查配置文件、令牌及 HTTPS 网关地址");
  process.exitCode = 1;
});
