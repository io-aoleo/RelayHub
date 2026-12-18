// Operator command. Run in the gateway container using node --input-type=module.
import { hostCall, createAccount } from "./operations.ts";
import { loadConfig, seal, unseal, profiles } from "./connections.ts";
import { verifyScope } from "./policy.ts";
import { randomBytes } from "node:crypto";
import ssh2 from "ssh2";
import pg from "pg";
import assert from "node:assert/strict";
const [action, alias, argument] = process.argv.slice(2);
const db = new pg.Pool({ max: 3 });
async function tx(fn) {
  const c = await db.connect();
  try {
    await c.query("begin");
    await c.query("select rev from hub where id=1 for update");
    await fn(c);
    await c.query("update hub set rev=rev+1");
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
async function main() {
  const rows = (
    await db.query("select doc from resources where doc->>'mode'='builtin'")
  ).rows.map((r) => r.doc);
  const ssh = rows.find((i) => i.ns === "ssh"),
    xhs = rows.find((i) => i.ns === "xhs");
  const all = await profiles(db);
  if (action === "account") {
    if (!all.some((p) => p.resource === xhs.id && p.alias === "main")) {
      if (argument) assert(/^[0-9a-f]{32}$/.test(argument));
      await createAccount(
        db,
        { alias: "main", label: "主账号" },
        argument || randomBytes(16).toString("hex"),
      );
    }
    console.log("XHS main registered");
    return;
  }
  if (action === "assign") {
    const a = (
      await db.query("select id,grants,scope from agents where name=$1", [
        alias,
      ])
    ).rows[0];
    assert(a);
    const selected = all.filter(
      (p) =>
        p.resource === ssh.id &&
        p.operations &&
        p.enabled &&
        argument.split(",").includes(p.alias),
    );
    const acc = all.find((p) => p.resource === xhs.id && p.alias === "main");
    assert.equal(selected.length, argument.split(",").length);
    assert(acc);
    const grants = [...new Set([...a.grants, ssh.id, xhs.id])];
    const scope = {
      ...a.scope,
      [ssh.id]: {
        environments: {
          ...a.scope[ssh.id]?.environments,
          ...Object.fromEntries(selected.map((p) => [p.id, ssh.tools])),
        },
      },
      [xhs.id]: {
        environments: { ...a.scope[xhs.id]?.environments, [acc.id]: xhs.tools },
      },
    };
    verifyScope(
      rows.filter((r) => grants.includes(r.id)),
      all,
      scope,
    );
    await tx(async (c) => {
      const saved = await c.query(
        "update agents set grants=$2,scope=$3 where id=$1 and grants=$4 and scope=$5::jsonb",
        [a.id, grants, scope, a.grants, a.scope],
      );
      assert.equal(saved.rowCount, 1);
      await c.query(
        "insert into audits(operation,target) values('ops.grant',$1)",
        [a.id],
      );
    });
    console.log(
      "Scoped assignment complete",
      selected.length,
      ssh.tools.length,
      xhs.tools.length,
    );
    return;
  }
  const p = all.find(
    (p) => p.alias === alias && p.resource === ssh.id && p.enabled,
  );
  assert(p);
  const config = await loadConfig(db, p.id, ssh.id);
  if (action === "key") {
    const row = (
      await db.query("select encrypted from host_keys where profile=$1", [p.id])
    ).rows[0];
    if (!row || !(await unseal(p.id, "ops", row.encrypted)).privateKey) {
      const key = ssh2.utils.generateKeyPairSync("ed25519");
      const encrypted = await seal(p.id, "ops", {
        privateKey: key.private,
        host: config.host,
        username: config.username,
        port: config.port,
        fingerprint: config.fingerprint,
      });
      await tx(async (c) => {
        await c.query(
          "insert into host_keys(profile,encrypted,xhs) values($1,$2,$3) on conflict(profile) do update set encrypted=excluded.encrypted where not host_keys.active",
          [p.id, encrypted, argument === "xhs"],
        );
        await c.query(
          "insert into audits(operation,target) values('ops.enroll',$1)",
          [p.id],
        );
      });
    }
    const stored = (
      await db.query("select encrypted from host_keys where profile=$1", [p.id])
    ).rows[0];
    const data = await unseal(p.id, "ops", stored.encrypted);
    const pub = ssh2.utils
      .parseKey(data.privateKey)
      .getPublicSSH()
      .toString("base64");
    console.log("ssh-ed25519 " + pub);
    return;
  }
  if (action === "activate") {
    for (const tool of [
      "docker_list",
      "file_list",
      "project_list",
      "service_list",
    ]) {
      const result = await hostCall(
        db,
        p.id,
        { phase: "read", tool, args: {} },
        undefined,
        true,
      );
      assert(Array.isArray(result));
      console.log(alias, tool, result.length);
    }
    await tx(async (c) => {
      await c.query("update host_keys set active=true where profile=$1", [
        p.id,
      ]);
      await c.query(
        "insert into audits(operation,target) values('ops.activate',$1)",
        [p.id],
      );
    });
    return;
  }
  throw Error("Unknown operation");
}
try {
  await main();
} catch (e) {
  console.error(
    "Operation failed",
    e.code || e.name,
    e.name === "Error" ? String(e.message).slice(0, 90) : "",
  );
  process.exitCode = 1;
} finally {
  await db.end();
}
