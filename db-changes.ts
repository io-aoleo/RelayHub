import type {
  Connection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import type { Redis } from "ioredis";
import { createHash } from "node:crypto";
import { Problem } from "./providers.ts";

export const sqlWrites = ["insert_row", "update_row", "delete_row"];
export const redisWrites = ["set", "delete", "expire", "persist"];
export const isDb = (ns: string): ns is "mysql" | "redis" =>
  ns === "mysql" || ns === "redis";
export const dbWrites = (ns: string) =>
  ns === "mysql" ? sqlWrites : ns === "redis" ? redisWrites : [];
export type Change =
  { phase: "preview" } | { phase: "execute"; revision: string };
type Value = string | number | boolean | null;
type Fields = Record<string, Value>;
type Plan = Record<string, unknown>;
export type Preview = { plan: Plan; revision: string };
const revision = (fields: unknown) =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex");
function current(actual: string, expected: string) {
  if (!expected || actual !== expected)
    throw new Problem("数据或结构在申请后发生了变化，请重新申请");
}
function quote(name: string) {
  if (
    typeof name !== "string" ||
    !/^[a-zA-Z_][a-zA-Z0-9_$]{0,63}$/.test(name) ||
    ["__proto__", "constructor", "prototype"].includes(name)
  )
    throw new Problem("表名或字段名无效");
  return "`" + name + "`";
}
function entries(fields: Fields) {
  if (
    !fields ||
    typeof fields !== "object" ||
    Array.isArray(fields) ||
    !Object.keys(fields).length ||
    Object.keys(fields).length > 32
  )
    throw new Problem("请指定字段及其值");
  for (const [name, v] of Object.entries(fields)) {
    quote(name);
    if (
      (v !== null && !["number", "boolean", "string"].includes(typeof v)) ||
      (typeof v === "number" &&
        (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER))
    )
      throw new Problem("字段值无效，大整数请用字符串传递");
  }
  return Object.entries(fields);
}
function previewValue(k: string, v: unknown, original = false) {
  if (
    /password|secret|authorization|cookie|credential|token|private.?key|api.?key/i.test(
      k,
    )
  )
    return "（敏感值已隐藏）";
  if (original && typeof v === "string" && v.length > 1024)
    return v.slice(0, 1024) + "…（截断）";
  return v;
}
function display(fields: Fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, previewValue(k, v)]),
  );
}
const schemaQuery = `SELECT c.COLUMN_NAME,c.COLUMN_KEY,c.COLUMN_TYPE,c.EXTRA,c.IS_NULLABLE,c.COLUMN_DEFAULT,c.COLLATION_NAME,c.GENERATION_EXPRESSION,pk.ORDINAL_POSITION
 FROM information_schema.COLUMNS AS c JOIN information_schema.TABLES AS t
 ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME
 LEFT JOIN information_schema.KEY_COLUMN_USAGE AS pk
 ON pk.TABLE_SCHEMA=c.TABLE_SCHEMA AND pk.TABLE_NAME=c.TABLE_NAME AND pk.COLUMN_NAME=c.COLUMN_NAME AND pk.CONSTRAINT_NAME='PRIMARY'
 WHERE c.TABLE_SCHEMA=DATABASE() AND BINARY c.TABLE_NAME=BINARY ? AND t.ENGINE='InnoDB' AND t.TABLE_TYPE='BASE TABLE' ORDER BY c.ORDINAL_POSITION`;

export async function mysqlChange(
  client: Connection,
  database: string,
  tool: string,
  args: { table: string; values: Fields; where: Fields },
  change: Change,
): Promise<Preview | { ok: true }> {
  if (!sqlWrites.includes(tool)) throw new Problem("未知 MySQL 操作");
  const table = quote(args.table);
  const insert = tool === "insert_row",
    del = tool === "delete_row",
    write = change.phase === "execute";
  const edited = del ? [] : entries(args.values);
  const match = insert ? [] : entries(args.where);
  const plan: Plan = { database, table: args.table };
  if (write) {
    await client.query(
      "SET SESSION innodb_lock_wait_timeout=4, SESSION lock_wait_timeout=4",
    );
    await client.beginTransaction();
  }
  try {
    // Open the target within this transaction to hold the metadata lock through commit.
    await client.query("SELECT 1 FROM " + table + " LIMIT 0");
    const [cols] = await client.execute<RowDataPacket[]>(schemaQuery, [
      args.table,
    ]);
    if (!cols.length)
      throw new Problem(
        "仅支持指定库中可访问的 InnoDB 基表，请检查大小写和权限",
      );
    const keys: string[] = cols.filter((c) => c[8] != null).map((c) => c[0]);
    if (
      !insert &&
      (!keys.length ||
        keys.length !== match.length ||
        !match.every(
          ([k, v]) =>
            keys.includes(k) &&
            (typeof v === "string" || typeof v === "number"),
        ))
    )
      throw new Problem("更新或删除须用完整主键精确指定一行");
    for (const [k] of edited) {
      const col = cols.find((c) => c[0] === k);
      if (
        !col ||
        /VIRTUAL GENERATED|STORED GENERATED/i.test(col[3]) ||
        (!insert && keys.includes(k))
      )
        throw new Problem("字段不存在、为生成列或尝试修改主键");
    }
    const condition = match.map(([k]) => quote(k) + " = ?").join(" AND ");
    const params = match.map(([, v]) => v);
    let version: string | null = null;
    if (!insert) {
      const digestParts = cols.map(
        (c) => "COALESCE(SHA2(CAST(" + quote(c[0]) + " AS BINARY),256),'-')",
      );
      const columns = [
        "SHA2(CONCAT_WS(':'," + digestParts.join(",") + "),256)",
        ...match.map(([k]) => "CAST(" + quote(k) + " AS CHAR)"),
        ...edited.map(([k]) => "LEFT(CAST(" + quote(k) + " AS CHAR),1025)"),
      ];
      const [rows] = await client.execute<RowDataPacket[]>(
        "SELECT " +
          columns.join(",") +
          " FROM " +
          table +
          " WHERE " +
          condition +
          " LIMIT 2" +
          (write ? " FOR UPDATE" : ""),
        params,
      );
      if (
        rows.length !== 1 ||
        !match.every(([, v], n) => String(rows[0][1 + n]) === String(v))
      )
        throw new Problem("没有精确匹配的主键记录，请核对数据");
      version = String(rows[0][0]);
      if (!/^[a-f0-9]{64}$/.test(version))
        throw new Problem("无法验证原始行，未执行");
      plan.where = display(args.where);
      if (!del)
        plan.before = Object.fromEntries(
          edited.map(([k], n) => [
            k,
            previewValue(k, rows[0][1 + match.length + n], true),
          ]),
        );
    }
    if (!del) plan.after = display(args.values);
    const hash = revision([database, tool, args, cols, version]);
    if (!write) return { plan, revision: hash };
    current(hash, change.revision);
    const columns = edited.map(([k]) => quote(k)),
      data = edited.map(([, v]) => v);
    const sql = insert
      ? "INSERT INTO " +
        table +
        " (" +
        columns.join(",") +
        ") VALUES (" +
        columns.map(() => "?").join(",") +
        ")"
      : del
        ? "DELETE FROM " + table + " WHERE " + condition + " LIMIT 1"
        : "UPDATE " +
          table +
          " SET " +
          columns.map((k) => k + " = ?").join(",") +
          " WHERE " +
          condition +
          " LIMIT 1";
    const [out] = await client.execute<ResultSetHeader>(sql, [
      ...data,
      ...params,
    ]);
    if (out.affectedRows !== 1 || out.warningStatus)
      throw new Problem("受影响的行数异常或数据库返回了警告，已取消写入");
    await client.commit();
    return { ok: true };
  } catch (e: any) {
    if (write) await client.rollback().catch(() => {});
    if (e?.code === "ER_DUP_ENTRY")
      throw new Problem("主键或唯一键冲突，未写入");
    if (
      e?.code === "ER_TABLEACCESS_DENIED_ERROR" ||
      e?.code === "ER_COLUMNACCESS_DENIED_ERROR"
    )
      throw new Problem("数据库账号权限不足，请检查所需的读写权限");
    throw e;
  }
}

export async function redisChange(
  client: Redis,
  database: string,
  prefix: string,
  tool: string,
  args: { key: string; value?: string; ttlSeconds?: number },
  change: Change,
): Promise<Preview | { ok: true }> {
  const { key, value, ttlSeconds } = args;
  if (
    !redisWrites.includes(tool) ||
    typeof key !== "string" ||
    !key ||
    !key.startsWith(prefix)
  )
    throw new Problem("无效操作或键不在允许的前缀内");
  if (
    tool === "set" &&
    (typeof value !== "string" || Buffer.byteLength(value) > 16384)
  )
    throw new Problem("仅支持 16 KiB 以内的字符串");
  if (
    (tool === "expire" || ttlSeconds !== undefined) &&
    (!Number.isInteger(ttlSeconds) ||
      !ttlSeconds ||
      ttlSeconds < 1 ||
      ttlSeconds > 31536000)
  )
    throw new Problem("过期时间须为 1 至 31536000 秒");
  if (change.phase === "execute") await client.watch(key);
  const type = await client.type(key);
  if (type !== "string" && type !== "none")
    throw new Problem("当前只允许修改字符串键，不能覆盖其他类型");
  const exists = type !== "none";
  if (!exists && tool !== "set") throw new Problem("键不存在或已过期");
  let old: string | null = null,
    deadline = -2;
  if (exists) {
    const buf = await client.getrangeBuffer(key, 0, 16384);
    if (buf.length > 16384 || !Buffer.from(buf.toString()).equals(buf))
      throw new Problem("已有值超过 16 KiB 或不是 UTF-8 文本，已停止操作");
    old = buf.toString();
    // Absolute expiry stays stable while an approval is pending.
    const ttl = await client.pttl(key);
    if (ttl === -2) throw new Problem("键已过期，请重新申请");
    try {
      deadline =
        ttl === -1 ? -1 : Number(await client.call("PEXPIRETIME", key));
    } catch {
      throw new Problem(
        "无法核对已有键的过期时间，请使用 Redis 7 或更高版本并授权 PEXPIRETIME",
      );
    }
    if (
      !Number.isSafeInteger(deadline) ||
      deadline < -1 ||
      deadline > 8640000000000000
    )
      throw new Problem("无法核对过期时间，请重新申请");
    if (tool === "persist" && deadline === -1)
      throw new Problem("该键已经是永久键");
  }
  const rev = revision([database, tool, args, old, deadline]);
  if (change.phase === "preview") {
    const plan: Plan = {
      database,
      key,
      expiry: !exists
        ? "键不存在"
        : deadline === -1
          ? "永久"
          : new Date(deadline).toISOString(),
      afterExpiry:
        tool === "delete"
          ? "删除"
          : tool === "persist"
            ? "永久"
            : ttlSeconds
              ? "执行后 " + ttlSeconds + " 秒"
              : exists
                ? "保留原有效期"
                : "永久",
    };
    if (exists) plan.before = previewValue(key, old);
    if (tool === "set") plan.after = previewValue(key, value);
    return { plan, revision: rev };
  }
  current(rev, change.revision);
  const txn = client.multi();
  if (tool === "delete") txn.del(key);
  else if (tool === "expire") txn.expire(key, ttlSeconds!);
  else if (tool === "persist") txn.persist(key);
  else if (ttlSeconds !== undefined) {
    if (exists) txn.set(key, value!, "EX", ttlSeconds, "XX");
    else txn.set(key, value!, "EX", ttlSeconds, "NX");
  } else if (exists) txn.set(key, value!, "KEEPTTL", "XX");
  else txn.set(key, value!, "NX");
  const results = await txn.exec();
  if (
    !results ||
    results.length !== 1 ||
    results[0][0] ||
    results[0][1] !== (tool === "set" ? "OK" : 1)
  )
    throw new Problem("写入未确认，键可能已改变，请检查状态后再申请");
  return { ok: true };
}
