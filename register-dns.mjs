// Operator-only registration. A blank installation can publish a disabled service.
import pg from "pg";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  alicloud,
  checkZones,
  dnsTools,
  readKey,
  zones,
  DnsProblem,
} from "./alidns.ts";
const id = () => randomBytes(16).toString("hex");
const db = new pg.Client();
async function main() {
  // 示例域名仅供空白部署生成工具目录，不应使用真实凭据向云端查询它。
  if (zones.includes("example.com") && !process.argv.includes("--idle"))
    throw Error("Configure ALIDNS_ZONES before registering DNS");
  const idle = process.argv.includes("--idle");
  if (!idle) await checkZones(alicloud(await readKey()));
  if (process.argv.includes("--check")) {
    if (idle) throw Error("incompatible flags");
    console.log("AliDNS read check passed", zones);
    return;
  }
  await db.connect();
  await db.query("BEGIN");
  await db.query("SELECT rev FROM hub WHERE id=1 FOR UPDATE");
  const prev = (
    await db.query(
      "select doc from resources where doc->>'kind'='service' and doc->>'ns'='alidns' for update",
    )
  ).rows[0]?.doc;
  if (prev && prev.mode !== "builtin")
    throw new DnsProblem("命名空间 alidns 已被占用，未替换任何配置");
  if (prev && idle) {
    console.log("Existing DNS service unchanged");
    return;
  }
  const key = prev?.id || id();
  const doc = {
    id: key,
    guide: prev?.guide,
    ns: "alidns",
    name: "阿里云 DNS",
    desc: "查询与管理 " + zones.join("、") + " 的解析记录，写入前可预览变更。",
    mode: "builtin",
    key: "alidns",
    kind: "service",
    ver: "1.0.0",
    status: idle ? "idle" : "live",
    defs: dnsTools,
    tools: dnsTools.map((t) => t.name),
    time: Date.now(),
  };
  const changed = prev && !isDeepStrictEqual(dnsTools, prev.defs);
  if (changed)
    await db.query(
      "update agents set scope=scope-$1::text,grants=array_remove(grants,$1)",
      [key],
    );
  await db.query(
    "insert into resources(id,doc) values($1,$2) on conflict(id) do update set doc=excluded.doc",
    [key, doc],
  );
  if (!prev || changed)
    await db.query("insert into versions(uid,item_id,doc) values($1,$2,$3)", [
      id(),
      key,
      doc,
    ]);
  await db.query("update hub set rev=rev+1 where id=1");
  await db.query(
    "insert into audits(operation,target) values('alidns.register',$1)",
    [key],
  );
  await db.query("COMMIT");
  console.log(
    "AliDNS registered",
    doc.status,
    doc.tools.length,
    "tools",
    zones,
  );
}
try {
  await main();
} catch (e) {
  console.error(
    e instanceof DnsProblem ? e.message : "DNS registration failed",
  );
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
