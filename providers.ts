import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Agent, fetch as safeFetch } from "undici";
import ip from "ipaddr.js";
import { lookup } from "node:dns/promises";
import { isIP, createConnection } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile, readFile, stat, access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fromBuffer, type Entry } from "yauzl";
import { z } from "zod";
import type { Binding } from "./bindings.ts";
import { domains } from "./egress.ts";
import { Ajv } from "ajv";
export class Problem extends Error {}
export const id = () => randomBytes(16).toString("hex");
export const schema = z.object({
  name: z.string().trim().min(1).max(64),
  ns: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .refine((n) => n !== "hub"),
  kind: z.enum(["skill", "service"]),
  mode: z.enum(["host", "text", "remote"]),
  desc: z.string().trim().min(1).max(1024),
  ver: z.string().trim().min(1).max(24),
  status: z.enum(["idle", "live", "error"]),
  body: z.string().max(131072).optional(),
  url: z.string().max(1024).optional(),
  domains: domains.optional(),
  dependencies: z
    .array(
      z
        .string()
        .regex(/^(?:skill:[a-z0-9-]{1,64}|[a-z0-9-]{1,24}__[\w.-]{1,64})$/),
    )
    .max(100)
    .optional(),
  file: z.string().max(240).optional(),
  runtime: z.enum(["Node.js", "Python"]).optional(),
  entry: z.string().max(180).optional(),
});
type Def = {
  name: string;
  description?: string;
  inputSchema: { type: "object"; [k: string]: unknown };
};
// Built-in services are provisioned by the operator, never by the upload schema.
export type Item = Omit<z.infer<typeof schema>, "mode"> & {
  mode: z.infer<typeof schema>["mode"] | "builtin" | "node";
  nodeId?: string;
  offer?: import("./node-policy.ts").Offer;
  id: string;
  artifact?: string;
  bindings?: Omit<Binding, "value">[];
  bindingId?: string;
  grantRevision?: string;
  guide?: string;
  time: number;
  defs: Def[];
  tools: string[];
  key: string;
};

export function checkURL(str: string) {
  const u = new URL(str);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.port ||
    isIP(u.hostname.replace(/^\[|\]$/g, "")) ||
    !u.hostname.includes(".") ||
    u.hostname.endsWith(".local")
  )
    throw new Problem("请使用 HTTPS 公共域名及默认端口");
  return u;
}
async function remote(str: string, signal: AbortSignal, values: Binding[]) {
  const u = checkURL(str);
  const records = await lookup(u.hostname, { all: true, family: 4 });
  if (
    !records.length ||
    records.some(
      (v) =>
        ip.parse(v.address).range() !== "unicast" ||
        v.address === "100.100.100.200",
    )
  )
    throw new Problem("远程地址不允许访问");
  const dispatcher = new Agent({
    autoSelectFamily: false,
    connect: {
      timeout: 6000,
      lookup: (_h, _o, cb) => cb(null, records[0].address, 4),
    },
    maxResponseSize: 2097152,
  });
  const transport = new StreamableHTTPClientTransport(u, {
    fetch: async (url, opts) => {
      if (new URL(String(url)).href !== u.href)
        throw new Error("Unexpected endpoint");
      const requestSignal = opts?.signal
        ? AbortSignal.any([signal, opts.signal])
        : signal;
      // 仅在已验证且禁止重定向的目标请求上添加认证信息。
      const headers = new Headers(opts?.headers);
      for (const row of values)
        headers.set(
          row.name,
          row.kind === "bearer" ? "Bearer " + row.value : row.value,
        );
      return (await safeFetch(u, {
        ...(opts as any),
        headers,
        dispatcher,
        redirect: "error",
        signal: requestSignal,
      })) as unknown as Response;
    },
  });
  return { transport, close: () => dispatcher.destroy() };
}
export async function via<T>(
  item: Item,
  fn: (c: Client) => Promise<T>,
  outer?: AbortSignal,
  values: Binding[] = [],
) {
  const timeout = AbortSignal.timeout(32000),
    signal = outer ? AbortSignal.any([timeout, outer]) : timeout;
  const client = new Client(
    { name: "relayhub-upstream", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  const conn =
    item.mode === "remote"
      ? await remote(item.url!, signal, values)
      : {
          transport: new StdioClientTransport({
            command: process.execPath,
            args: ["bridge.mjs", item.artifact!, item.entry!],
            env: {
              RELAYHUB_DOMAINS: JSON.stringify(item.domains || []),
              RELAYHUB_JOB_ENV: JSON.stringify(
                Object.fromEntries(values.map((x) => [x.name, x.value])),
              ),
            },
            stderr: "ignore",
            maxBufferSize: 2097152,
          }),
          close: () => {},
        };
  const abort = () => {
    void client.close().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    await client.connect(conn.transport, { signal, timeout: 14000 });
    const result = await fn(client);
    // 拦截工具定义和响应中直接回显的长凭据，仍需只接入可信的代码和上游。
    if (values.length) {
      const serialized = JSON.stringify(result);
      if (
        values.some(
          (x) =>
            x.value.length >= 8 &&
            serialized.includes(JSON.stringify(x.value).slice(1, -1)),
        )
      )
        throw new Problem("上游返回内容包含运行凭据，已拦截");
    }
    return result;
  } catch (e) {
    if (e instanceof Problem) throw e;
    console.warn("upstream", item.id, e instanceof Error ? e.name : "error");
    throw new Problem(
      signal.aborted
        ? "请求已取消或超时"
        : "无法连接或调用 MCP，请检查入口、依赖、协议和并发限制",
    );
  } finally {
    signal.removeEventListener("abort", abort);
    await client.close().catch(() => {});
    await conn.close();
  }
}
export async function discover(client: Client, ns: string): Promise<Def[]> {
  let cursor: string | undefined,
    pages = 0;
  const defs: Def[] = [];
  do {
    if (++pages > 16) throw new Problem("工具分页超过限制");
    const r = await client.listTools({ cursor });
    for (const t of r.tools) {
      if (
        !/^[\w.-]+$/.test(t.name) ||
        ns.length + t.name.length > 62 ||
        defs.some((x) => x.name === t.name)
      )
        throw new Problem("工具重名或含命名空间后超过 64 字符");
      if (defs.length >= 100 || JSON.stringify(t).length > 32000)
        throw new Problem("工具清单或定义过大");
      defs.push({
        name: t.name,
        description: t.description || t.name,
        inputSchema: t.inputSchema,
      });
    }
    cursor = r.nextCursor;
  } while (cursor);
  if (!defs.length || JSON.stringify(defs).length > 262144)
    throw new Problem("服务未提供工具或工具目录过大");
  return defs.sort((a, b) => a.name.localeCompare(b.name));
}
export function validate(def: Def, args: Record<string, unknown>) {
  const ajv = new Ajv({
    strict: false,
    validateFormats: false,
    ownProperties: true,
    allErrors: false,
  });
  try {
    if (ajv.validate(def.inputSchema, args)) return;
  } catch {
    throw new Problem("工具 Schema 不受支持");
  }
  throw new Problem("工具参数不符合输入 Schema");
}

function entries(data: Buffer, dir: string) {
  return new Promise<void>((ok, bad) => {
    fromBuffer(
      data,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (err, zip) => {
        if (err || !zip) return bad(new Problem("ZIP 格式错误"));
        let sum = 0;
        const seen = new Set<string>();
        const fail = () => {
          zip.close();
          bad(new Problem("ZIP 文件名、类型、大小或内容不符合要求"));
        };
        zip.on("error", fail);
        zip.on("end", ok);
        zip.on("entry", (file: Entry) => {
          const name = file.fileName,
            kind = (file.externalFileAttributes >>> 16) & 0xf000;
          if (
            seen.has(name) ||
            seen.size >= 1200 ||
            name.length > 240 ||
            name.includes("\\") ||
            name.includes(":") ||
            name.startsWith("/") ||
            /(^|\/)(\.{1,2}|\.npmrc|\.env[^/]*|\.git|node_modules|\.deps)(\/|$)/i.test(
              name,
            ) ||
            /\.(zip|tar|tgz|gz|rar|7z)$/i.test(name) ||
            file.isEncrypted() ||
            ![0, 0x8000, 0x4000].includes(kind) ||
            file.uncompressedSize > 24000000 ||
            sum + file.uncompressedSize > 100000000
          )
            return fail();
          seen.add(name);
          if (name.endsWith("/")) return zip.readEntry();
          zip.openReadStream(file, (error, stream) => {
            if (error || !stream) return fail();
            (async () => {
              const buffers: Buffer[] = [];
              let bytes = 0;
              for await (const block of stream) {
                sum += block.length;
                bytes += block.length;
                if (bytes > file.uncompressedSize || sum > 100000000)
                  throw Error();
                buffers.push(block);
              }
              const path = join(dir, name);
              await mkdir(dirname(path), { recursive: true });
              await writeFile(path, Buffer.concat(buffers), {
                flag: "wx",
                mode: 0o644,
              });
              zip.readEntry();
            })().catch(fail);
          });
        });
        zip.readEntry();
      },
    );
  });
}
async function present(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
async function install(job: string, artifact: string) {
  return new Promise<void>((ok, bad) => {
    const s = createConnection("/ipc/runner.sock"),
      fail = () => {
        s.destroy();
        bad(new Problem("依赖安装失败或执行器正忙，请检查锁文件和依赖源"));
      };
    s.setTimeout(185000, fail).on("error", fail);
    s.on("connect", () =>
      s.write(JSON.stringify({ job, id: artifact }) + "\n"),
    );
    let answer = "";
    s.on("data", (b) => {
      answer += b;
    });
    s.on("end", () => (answer.trim() === "OK" ? ok() : fail()));
  });
}
export async function unpack(item: Item, data: Buffer) {
  if (!data.length || data.length > 20971520)
    throw new Problem("服务包需要在 20 MB 以内");
  const artifact = id(),
    base = "/store/" + artifact,
    dir = base + "/src";
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(base + "/source.zip", data, { flag: "wx" });
    await entries(data, dir);
    const entry = item.entry!;
    if (!(await stat(join(dir, entry))).isFile())
      throw new Problem("入口文件不存在");
    if (item.runtime === "Node.js" && (await present(dir + "/package.json"))) {
      const pkg = JSON.parse(await readFile(dir + "/package.json", "utf8"));
      if (Object.keys(pkg.dependencies || {}).length) {
        if (!(await present(dir + "/package-lock.json")))
          throw new Problem("请在根目录提供 package-lock.json");
        const lock = JSON.parse(
          await readFile(dir + "/package-lock.json", "utf8"),
        );
        if (
          lock.lockfileVersion !== 3 ||
          pkg.workspaces ||
          !lock.packages ||
          Object.entries(lock.packages).some(
            ([name, v]: [string, any]) =>
              name &&
              (!name.startsWith("node_modules/") ||
                !/^https:\/\/registry.npmjs.org\/[^?#]+$/.test(v.resolved) ||
                !/^sha512-/.test(v.integrity)),
          )
        )
          throw new Problem("请提供 npm 官方源、含完整性摘要的 v3 锁文件");
        await install("node-install", artifact);
      }
    }
    if (
      item.runtime === "Python" &&
      (await present(dir + "/requirements.txt"))
    ) {
      const lines = (await readFile(dir + "/requirements.txt", "utf8"))
        .replace(/\\\r?\n/g, " ")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith("#"));
      if (
        lines.some(
          (s) =>
            !/^[a-zA-Z0-9_.-]+==[\w.+-]+(?:\s+--hash=sha256:[a-fA-F0-9]{64})+$/.test(
              s,
            ),
        )
      )
        throw new Problem("Python 依赖须固定版本和 SHA256，仅支持 wheel");
      if (lines.length) await install("py-install", artifact);
    }
    return artifact;
  } catch (e) {
    await rm(base, { recursive: true, force: true });
    throw e instanceof Problem
      ? e
      : new Problem("请检查项目根目录、入口和依赖清单");
  }
}
