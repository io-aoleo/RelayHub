// This deployment step accepts a verifier only. It cannot change an existing account.
import pg from "pg";
import { readFileSync } from "node:fs";
const verifier = readFileSync(0, "utf8").trim();
if (!/^[a-f0-9]{64}$/.test(verifier))
  throw Error("Expected a SHA-256 verifier");
const db = new pg.Client();
await db.connect();
try {
  const changed = await db.query(
    "UPDATE admin_account SET setup_digest=$1,setup_expires=now()+interval '7 days' WHERE username IS NULL RETURNING setup_expires",
    [verifier],
  );
  if (changed.rowCount !== 1)
    throw Error("An administrator already exists. Nothing changed.");
  console.log(
    "Initial setup available until",
    changed.rows[0].setup_expires.toISOString(),
  );
} finally {
  await db.end();
}
