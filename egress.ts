import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { unlinkSync } from "node:fs";
import ip from "ipaddr.js";
import { z } from "zod";

// 托管程序只能调用本次任务的本地套接字。由桥接进程验证域名并发起 TLS，容器始终无网卡出口。
export const domains = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .max(253)
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
      .refine((s) => !s.endsWith(".local")),
  )
  .max(8)
  .transform((a) => [...new Set(a)].sort());
const spec = z
  .object({
    url: z.string().max(4096),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    headers: z
      .record(
        z
          .string()
          .regex(
            /^(?:accept|authorization|content-type|x-api-key|user-agent)$/i,
          ),
        z
          .string()
          .max(4096)
          .regex(/^[\x20-\x7e]*$/),
      )
      .default({}),
    body: z.string().max(131072).optional(),
  })
  .strict();
export async function outbound(allowed: string[], job: unknown) {
  const data = spec.parse(job),
    u = new URL(data.url);
  if (
    u.protocol !== "https:" ||
    !allowed.includes(u.hostname) ||
    u.port ||
    u.username ||
    u.password ||
    u.hash
  )
    throw Error();
  const records = await lookup(u.hostname, { all: true, family: 4 });
  if (
    !records.length ||
    records.some(
      (r) =>
        ip.parse(r.address).range() !== "unicast" ||
        r.address === "100.100.100.200",
    )
  )
    throw Error();
  // 固定已校验的公网 IP，校验证书主机名，不转发跳转、代理头或客户端指定的 Host。
  return new Promise((resolve, reject) => {
    const r = request(
      {
        hostname: records[0].address,
        servername: u.hostname,
        port: 443,
        method: data.method,
        path: u.pathname + u.search,
        headers: { ...data.headers, host: u.hostname },
        agent: false,
        signal: AbortSignal.timeout(10000),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (b: Buffer) => {
          bytes += b.length;
          if (bytes > 1048576) res.destroy(new Error());
          else chunks.push(b);
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    r.on("error", reject);
    r.end(data.body);
  });
}
export async function serveEgress(artifact: string, allowed: string[]) {
  const key = randomBytes(12).toString("hex"),
    path = "/store/" + artifact + "/net-" + key;
  let remaining = 16;
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(13000, () => socket.destroy());
    if (--remaining < 0) {
      socket.destroy();
      return;
    }
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", async (chunk) => {
      buf += chunk;
      if (buf.length > 196608) {
        socket.destroy();
        return;
      }
      if (!buf.includes("\n")) return;
      socket.pause();
      socket.removeAllListeners("data");
      try {
        socket.end(
          JSON.stringify(await outbound(allowed, JSON.parse(buf))) + "\n",
        );
      } catch {
        socket.end('{"error":"Request denied or upstream unavailable"}\n');
      }
    });
  });
  server.maxConnections = 3;
  await new Promise<void>((ok, bad) => {
    server.once("error", bad);
    server.listen(path, () => ok());
  });
  process.on("exit", () => {
    try {
      unlinkSync(path);
    } catch {}
  });
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.on(sig, () => process.exit(0));
  return key;
}
