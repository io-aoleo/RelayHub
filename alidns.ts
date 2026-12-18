import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

export class DnsProblem extends Error {}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const encode = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
const endpoint = "alidns.aliyuncs.com";
const version = "2015-01-09";
const fields = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9]{12,64}$/),
    secret: z.string().regex(/^[\x21-\x7e]{16,128}$/),
  })
  .strict();
type Credentials = z.infer<typeof fields>;
export const zones = (process.env.ALIDNS_ZONES || "example.com")
  .toLowerCase()
  .split(",")
  .map((v) => v.trim())
  .filter(Boolean);
if (!zones.length || zones.some((z) => !/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(z)))
  throw Error("Invalid ALIDNS_ZONES");
type Params = Record<string, string | number>;
export function sign(
  key: Credentials,
  action: string,
  params: Params,
  host = endpoint,
  apiVersion = version,
  date = new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  nonce: string = randomUUID(),
) {
  const query = Object.keys(params)
    .sort()
    .map((k) => encode(k) + "=" + encode(String(params[k])))
    .join("&");
  const headers: Record<string, string> = {
    host,
    "x-acs-action": action,
    "x-acs-content-sha256": sha(""),
    "x-acs-date": date,
    "x-acs-signature-nonce": nonce,
    "x-acs-version": apiVersion,
  };
  const names = Object.keys(headers).sort(),
    signed = names.join(";");
  const canonical = [
    "POST",
    "/",
    query,
    names.map((k) => k + ":" + headers[k] + "\n").join(""),
    signed,
    sha(""),
  ].join("\n");
  const algorithm = "ACS3-HMAC-SHA256";
  const signature = createHmac("sha256", key.secret)
    .update(algorithm + "\n" + sha(canonical))
    .digest("hex");
  headers.authorization =
    algorithm +
    " Credential=" +
    key.id +
    ",SignedHeaders=" +
    signed +
    ",Signature=" +
    signature;
  return { headers, query };
}
export async function readKey(): Promise<Credentials> {
  try {
    return fields.parse(
      JSON.parse(
        await readFile("/run/relayhub-alidns/credentials.json", "utf8"),
      ),
    );
  } catch {
    throw new DnsProblem("尚未配置有效的阿里云 DNS 密钥，请联系管理员。");
  }
}
const actions = [
  "DescribeDomainRecords",
  "DescribeDomainRecordInfo",
  "AddDomainRecord",
  "UpdateDomainRecord",
  "DeleteDomainRecord",
  "SetDomainRecordStatus",
] as const;
type Action = (typeof actions)[number];
type Cloud = (
  action: Action,
  p: Params,
  signal?: AbortSignal,
) => Promise<Record<string, unknown>>;
export function alicloud(key: Credentials): Cloud {
  return async (action, p, signal) => {
    if (!actions.includes(action)) throw new DnsProblem("不支持此操作");
    const { headers, query } = sign(key, action, p);
    const timeout = AbortSignal.timeout(9500);
    try {
      const res = await fetch("https://" + endpoint + "/?" + query, {
        method: "POST",
        redirect: "error",
        headers,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const body = (await res.json()) as Record<string, unknown>;
      if (!res.ok || body.Code) {
        const code = String(body.Code || res.status);
        throw new DnsProblem(
          "阿里云 DNS 请求未通过（" +
            (/^[\w.-]{1,96}$/.test(code) ? code : "API error") +
            "），请核对授权、记录和参数。",
        );
      }
      return body;
    } catch (err) {
      if (err instanceof DnsProblem) throw err;
      throw new DnsProblem(
        "阿里云 DNS 请求超时或响应异常。写入结果不确定时请先查记录，勿直接重试。",
      );
    }
  };
}
const types = ["A", "AAAA", "CNAME", "TXT", "MX", "CAA", "SRV", "NS"] as const;
const rr = z
  .string()
  .max(253)
  .regex(/^(@|\*|(?:\*\.)?[\w-]+(?:\.[\w-]+)*)$/);
const domain = z.string().default(zones[0]);
const recordId = z.string().regex(/^\d{1,32}$/);
const changeFields = {
  rr,
  type: z.enum(types),
  value: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  ttl: z.int().min(1).max(86400).optional(),
  priority: z.int().min(1).max(50).optional(),
  line: z
    .string()
    .regex(/^[\w-]{1,80}$/)
    .optional(),
};
const confirm = z
  .string()
  .uuid()
  .optional()
  .describe(
    "首次请求省略。核对变更并获得批准后，携带预览返回的 confirm 和相同参数再次调用。",
  );
const query = { domain, recordId };
const specs = {
  zones: z.strictObject({}),
  list: z.strictObject({
    domain,
    rr: rr.optional(),
    type: z.enum(types).optional(),
    page: z.int().min(1).max(100000).default(1),
    pageSize: z.int().min(1).max(100).default(20),
  }),
  get: z.strictObject(query),
  add: z.strictObject({ domain, ...changeFields, confirm }),
  update: z.strictObject({
    ...query,
    ...changeFields,
    rr: rr.optional(),
    type: changeFields.type.optional(),
    value: changeFields.value.optional(),
    confirm,
  }),
  set_status: z.strictObject({
    ...query,
    status: z.enum(["Enable", "Disable"]),
    confirm,
  }),
  delete: z.strictObject({ ...query, confirm }),
};
type Tool = keyof typeof specs;
const notes: Record<Tool, string> = {
  zones: "列出当前服务允许操作的域名。",
  list: "分页查询阿里云域名解析记录，可按主机记录 rr 与类型精确过滤。",
  get: "按字符串 recordId 查询一条 DNS 记录，并核对所属域名。",
  add: "新增一条解析。rr 是相对主机记录，根域填 @，默认 TTL 为 600 秒，MX 必填 priority。",
  update: "修改指定解析，仅填写要更改的字段，其余保持原值。",
  delete: "删除指定 ID 的单条解析。",
  set_status: "启用或暂停指定解析。",
};
export const dnsTools = (Object.keys(specs) as Tool[]).map((name) => {
  const { $schema, ...shape } = z.toJSONSchema(specs[name], {
    io: "input",
    target: "draft-7",
  });
  const props = shape.properties as Record<string, Record<string, unknown>>;
  if (props.domain) props.domain.enum = zones;
  return {
    name,
    description:
      notes[name] +
      (props.confirm
        ? " 默认只预览，必须先让用户核对变更后再提交 confirm。"
        : ""),
    inputSchema: { ...shape, type: "object" as const },
  };
});
type Row = {
  recordId: string;
  domain: string;
  rr: string;
  type: string;
  value: string;
  ttl: number;
  line: string;
  priority?: number;
  status: string;
  locked: boolean;
};
function row(value: unknown, zone: string): Row {
  const r = value as Record<string, unknown>;
  if (
    !r ||
    typeof r.DomainName !== "string" ||
    r.DomainName.toLowerCase() !== zone ||
    typeof r.RecordId !== "string" ||
    !recordId.safeParse(r.RecordId).success
  )
    throw new DnsProblem("记录不存在或不属于授权域名");
  if (
    typeof r.RR !== "string" ||
    typeof r.Value !== "string" ||
    typeof r.Type !== "string" ||
    typeof r.TTL !== "number" ||
    typeof r.Line !== "string"
  )
    throw new DnsProblem("无法核对阿里云返回的记录");
  return {
    recordId: r.RecordId,
    domain: zone,
    rr: r.RR,
    type: r.Type,
    value: r.Value,
    ttl: r.TTL,
    line: r.Line,
    ...(r.Type === "MX" ? { priority: Number(r.Priority) } : {}),
    status: String(r.Status),
    locked: r.Locked === true,
  };
}
const mutations = {
  add: "AddDomainRecord",
  update: "UpdateDomainRecord",
  delete: "DeleteDomainRecord",
  set_status: "SetDomainRecordStatus",
} as const;
const pending = new Map<
  string,
  { until: number; actor: string; spec: unknown }
>();
type Permit = () => Promise<void>;
export async function dnsCall(
  name: string,
  raw: Record<string, unknown>,
  actor: string,
  cloud: Cloud,
  permit: Permit,
  signal?: AbortSignal,
) {
  if (!Object.hasOwn(specs, name)) throw new DnsProblem("未知 DNS 工具");
  const parsed = specs[name as Tool].safeParse(raw);
  if (!parsed.success) throw new DnsProblem("DNS 参数不正确，请按工具定义填写");
  if (name === "zones") return { domains: zones };
  const args = parsed.data as Record<string, string | number>;
  const zone = String(args.domain);
  if (!zones.includes(zone)) throw new DnsProblem("域名未授权");
  if (name === "list") {
    const p: Params = {
      DomainName: zone,
      PageNumber: args.page,
      PageSize: args.pageSize,
    };
    if (args.rr || args.type) p.SearchMode = "COMBINATION";
    if (args.rr) p.RRKeyWord = args.rr;
    if (args.type) p.Type = args.type;
    const result = await cloud("DescribeDomainRecords", p, signal);
    const records = (result.DomainRecords as { Record?: unknown[] })?.Record;
    if (!Array.isArray(records) || typeof result.TotalCount !== "number")
      throw new DnsProblem("云解析返回的列表无效");
    return {
      total: result.TotalCount,
      page: args.page,
      pageSize: args.pageSize,
      records: records.map((r) => row(r, zone)),
    };
  }
  const before =
    name === "add"
      ? null
      : row(
          await cloud(
            "DescribeDomainRecordInfo",
            { RecordId: args.recordId },
            signal,
          ),
          zone,
        );
  if (before && before.recordId !== args.recordId)
    throw new DnsProblem("记录标识不一致");
  if (name === "get") return before;
  if (before?.locked) throw new DnsProblem("解析记录已锁定");
  const p: Params = before
    ? { RecordId: before.recordId }
    : { DomainName: zone };
  if (name === "add" || name === "update") {
    const type = String(args.type ?? before?.type);
    const host = String(args.rr ?? before?.rr);
    const value = String(args.value ?? before?.value);
    if (
      !changeFields.type.safeParse(type).success ||
      !rr.safeParse(host).success ||
      host.split(".").some((part) => part.length > 63) ||
      !changeFields.value.safeParse(value).success
    )
      throw new DnsProblem("请检查记录类型、主机记录和解析值");
    if (
      (type === "A" && isIP(value) !== 4) ||
      (type === "AAAA" && isIP(value) !== 6)
    )
      throw new DnsProblem("IP 地址与记录类型不符");
    if (
      name === "update" &&
      !Object.keys(changeFields).some((k) => args[k] !== undefined)
    )
      throw new DnsProblem("至少指定一项修改");
    Object.assign(p, {
      Type: type,
      RR: host,
      Value: value,
      TTL: args.ttl ?? before?.ttl ?? 600,
      Line: args.line ?? before?.line ?? "default",
    });
    if (type === "MX") {
      const priority = args.priority ?? before?.priority;
      if (!priority) throw new DnsProblem("MX 记录需要 priority");
      p.Priority = priority;
    } else if (args.priority !== undefined)
      throw new DnsProblem("仅 MX 支持 priority");
  } else if (name === "set_status") p.Status = args.status;
  const action = mutations[name as keyof typeof mutations];
  const spec = { domain: zone, action, before, parameters: p };
  const now = Date.now();
  for (const [id, entry] of pending) if (entry.until <= now) pending.delete(id);
  if (!args.confirm) {
    if (pending.size >= 256) throw new DnsProblem("预览数量过多，请稍候重试");
    const confirm = randomUUID();
    pending.set(confirm, { until: now + 300000, actor, spec });
    return {
      preview: true,
      ...spec,
      confirm,
      expiresInSeconds: 300,
      message:
        "尚未写入。请核对并获得用户批准，再用同一工具、原参数和 confirm 提交。",
    };
  }
  const token = String(args.confirm),
    entry = pending.get(token);
  if (!entry || entry.actor !== actor || !isDeepStrictEqual(entry.spec, spec))
    throw new DnsProblem("确认无效、已使用、已过期或记录发生变化，请重新预览");
  pending.delete(token);
  await permit();
  const result = await cloud(action, p, signal);
  if (!result.RecordId || !result.RequestId)
    throw new DnsProblem("提交结果不完整，请先查询记录，勿重复提交");
  return {
    preview: false,
    action,
    domain: zone,
    recordId: String(result.RecordId),
    requestId: String(result.RequestId),
  };
}

export async function checkZones(cloud: Cloud) {
  for (const zone of zones) {
    const result = await cloud("DescribeDomainRecords", {
      DomainName: zone,
      PageNumber: 1,
      PageSize: 1,
    });
    if (
      typeof result.TotalCount !== "number" ||
      !Array.isArray((result.DomainRecords as any)?.Record)
    )
      throw new DnsProblem("无法验证 DNS 查询权限");
  }
}
