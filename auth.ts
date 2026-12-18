import express, { type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { argon2, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { z } from "zod";

const hour = 3600000;
const profile = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const random = () => randomBytes(32).toString("hex");
const secret = z.string().min(1).max(256);
const username = z.string().trim().min(1).max(48);
const credentials = z.object({
  username,
  password: secret,
  remember: z.boolean().default(false),
});
const setupCookie = "relayhub_setup";
const setupKey = (req: Request) =>
  req.headers.cookie?.match(
    /(?:^|;\s*)relayhub_setup=([a-f0-9]{64})(?:;|$)/,
  )?.[1] || "";
const passwordUpdate = credentials.extend({ currentPassword: secret });
function validatePassword(username: string, password: string) {
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username))
    throw new Conflict(
      "账号需为 3 至 32 位英文字母、数字、点、下划线或短横线",
      { cause: 400 },
    );
  if (
    [...password].length < 12 ||
    !password.trim() ||
    password.toLowerCase() === username.toLowerCase()
  )
    throw new Conflict("密码至少 12 个字符，不能全为空格或与账号相同", {
      cause: 400,
    });
}
const sid = (req: Request) =>
  digest(
    req.headers.cookie?.match(
      /(?:^|;\s*)relayhub=(?:[a-f0-9]{32}\.)?([0-9a-f]{64})(?:;|$)/,
    )?.[1] || "",
  );
const options = (req: Request) => ({
  httpOnly: true,
  secure: req.secure,
  sameSite: "strict" as const,
  path: "/api",
});
let hashing = 0;
class Conflict extends Error {}
function derive(value: string, salt: Buffer): Promise<Buffer> {
  if (hashing >= 2) throw new Conflict("当前登录请求较多，请稍后重试");
  hashing++;
  return new Promise<Buffer>((resolve, reject) => {
    argon2(
      "argon2id",
      { ...profile, message: value, nonce: salt },
      (err, out) => (err ? reject(err) : resolve(out)),
    );
  }).finally(() => {
    hashing--;
  });
}
type Account = {
  username: string | null;
  salt: Buffer | null;
  password_hash: Buffer | null;
  generation: number;
};
async function verify(account: Account, value: string) {
  const proof = await derive(value, account.salt || Buffer.alloc(16));
  return (
    timingSafeEqual(
      proof,
      account.password_hash || Buffer.alloc(profile.tagLength),
    ) && !!account.username
  );
}
export async function newAccount(raw: unknown) {
  const { username, password } = credentials.parse(raw);
  validatePassword(username, password);
  const salt = randomBytes(16);
  return { username, salt, proof: await derive(password, salt) };
}
export async function mountAuth(app: express.Router, db: pg.Pool, space = "") {
  await db.query(`
 CREATE TABLE IF NOT EXISTS admin_account (
   singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
   username text, salt bytea, password_hash bytea,
   generation integer NOT NULL DEFAULT 0,
   setup_digest text, setup_expires timestamptz, changed_at timestamptz
 );
 INSERT INTO admin_account(singleton) VALUES(true) ON CONFLICT DO NOTHING;
 CREATE TABLE IF NOT EXISTS admin_sessions (
   digest text PRIMARY KEY, generation integer NOT NULL,
   remembered boolean NOT NULL,
   issued_at timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL
 );
 CREATE INDEX IF NOT EXISTS admin_session_expiry ON admin_sessions(expires);
 `);
  const load = async (): Promise<Account> =>
    (await db.query("SELECT * FROM admin_account")).rows[0];
  async function transaction(action: (c: pg.PoolClient) => Promise<void>) {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await action(c);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async function issue(
    req: Request,
    res: Response,
    remember: boolean,
    authorize: (c: pg.PoolClient, a: Account) => Promise<number>,
  ) {
    const key = random(),
      ttl = remember ? 30 * 24 * hour : 8 * hour;
    await transaction(async (c) => {
      // Serialize password changes with new session issuance.
      const locked: Account = (
        await c.query("select * from admin_account for update")
      ).rows[0];
      const version = await authorize(c, locked);
      await c.query(
        "DELETE FROM admin_sessions WHERE expires<=now() OR digest=$1",
        [sid(req)],
      );
      await c.query(
        "INSERT INTO admin_sessions(digest,generation,remembered,expires) VALUES($1,$2,$3,now()+$4::integer*interval '1 second')",
        [digest(key), version, remember, ttl / 1000],
      );
    });
    res.cookie("relayhub", space ? space + "." + key : key, {
      ...options(req),
      maxAge: ttl,
    });
    res.json({ ok: true });
  }
  const guard = () =>
    rateLimit({
      windowMs: 10 * 60 * 1000,
      limit: 10,
      skipSuccessfulRequests: true,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: "尝试次数过多，请稍后再试" },
    });
  const canSetUp = async (key: string) =>
    (
      await db.query(
        "SELECT 1 FROM admin_account WHERE username IS NULL AND setup_digest=$1 AND setup_expires>now()",
        [digest(key)],
      )
    ).rowCount === 1;
  const requireHeader: express.RequestHandler = (req, res, next) => {
    if (req.get("X-Relay") !== "1") return res.sendStatus(403);
    next();
  };
  // Enrollment is available for the empty singleton only. It never creates a session.
  const setupOptions = (req: Request) => ({
    ...options(req),
    path: "/api/setup",
  });
  app.post(
    "/api/setup/start",
    guard(),
    express.urlencoded({ extended: false, limit: "2kb", parameterLimit: 2 }),
    async (req, res) => {
      if (!req.is("application/x-www-form-urlencoded"))
        return res.sendStatus(415);
      const key = req.body?.setup;
      if (
        typeof key !== "string" ||
        !/^[0-9a-f]{64}$/.test(key) ||
        !(await canSetUp(key))
      )
        return res.redirect(303, "/#setup-closed");
      res.cookie(setupCookie, key, { ...setupOptions(req), maxAge: 600000 });
      res.redirect(303, "/#setup");
    },
  );
  app.post("/api/setup/verify", requireHeader, guard(), async (req, res) => {
    const key = setupKey(req);
    res.json({ ready: !!key && (await canSetUp(key)) });
  });
  app.post("/api/setup", requireHeader, guard(), async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "请检查首次设置所需的信息" });
    const setup = setupKey(req);
    const { username, password } = parsed.data;
    const unavailable = () =>
      new Conflict("首次设置入口已失效或管理员已设置", { cause: 403 });
    if (!setup || !(await canSetUp(setup))) throw unavailable();
    validatePassword(username, password);
    const salt = randomBytes(16),
      proof = await derive(password, salt);
    await transaction(async (c) => {
      const result = await c.query(
        "UPDATE admin_account SET username=$1,salt=$2,password_hash=$3,generation=generation+1,changed_at=now(),setup_digest=NULL,setup_expires=NULL WHERE username IS NULL AND setup_digest=$4 AND setup_expires>now()",
        [username, salt, proof, digest(setup)],
      );
      if (!result.rowCount) throw unavailable();
      await c.query(
        "INSERT INTO audits(operation,target) VALUES('account.setup','admin')",
      );
    });
    res.clearCookie(setupCookie, setupOptions(req));
    res.json({ ok: true });
  });
  app.post("/api/login", requireHeader, guard(), async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "请输入管理员账号和密码" });
    const input = parsed.data,
      account = await load();
    if (!account.username)
      return res.status(403).json({
        error: "请在部署电脑上打开 RelayHub-Setup.html，先设置管理员账号。",
      });
    const match = await verify(account, input.password);
    if (!match || input.username !== account.username)
      return res.status(401).json({ error: "账号或密码不正确，请重试。" });
    return issue(req, res, input.remember, async (_c, locked) => {
      if (locked.generation !== account.generation)
        throw new Conflict("密码已更新，请重新登录", { cause: 401 });
      return locked.generation;
    });
  });
  const admin = express.Router();
  app.use("/api/v1", admin);
  admin.use(async (req, res, next) => {
    const sessionId = sid(req);
    const result = await db.query(
      "SELECT a.username,s.expires,s.remembered FROM admin_sessions s JOIN admin_account a ON a.generation=s.generation WHERE s.digest=$1 AND s.expires>now()",
      [sessionId],
    );
    if (!result.rowCount)
      return res.status(401).json({ error: "请登录管理中心" });
    if (req.get("X-Relay") !== "1") return res.sendStatus(403);
    res.locals.sid = sessionId;
    const workspaceId = space || "primary";
    if (req.get("X-Workspace") && req.get("X-Workspace") !== workspaceId)
      return res.status(401).json({ error: "当前账号已切换，请刷新页面" });
    res.locals.auth = { ...result.rows[0], owner: !space, workspaceId };
    next();
  });
  admin.post("/logout", async (req, res) => {
    await db.query("DELETE FROM admin_sessions WHERE digest=$1", [
      res.locals.sid,
    ]);
    res.clearCookie("relayhub", options(req));
    res.json({ ok: true });
  });
  admin.post("/password", guard(), async (req, res) => {
    const parsed = passwordUpdate.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "请输入当前密码和新密码" });
    const input = parsed.data,
      account = await load();
    validatePassword(input.username, input.password);
    if (account.username !== input.username)
      return res.status(409).json({ error: "管理员账号不可修改" });
    if (!(await verify(account, input.currentPassword)))
      return res.status(403).json({ error: "当前密码不正确" });
    if (input.currentPassword === input.password)
      return res.status(400).json({ error: "新密码不能与当前密码相同" });
    const salt = randomBytes(16),
      proof = await derive(input.password, salt);
    return issue(req, res, input.remember, async (c, locked) => {
      const live = await c.query(
        "SELECT 1 FROM admin_sessions WHERE digest=$1 AND generation=$2 AND expires>now() FOR UPDATE",
        [res.locals.sid, locked.generation],
      );
      if (!live.rowCount || locked.generation !== account.generation)
        throw new Conflict("验证已过期，请重新登录", { cause: 403 });
      await c.query(
        "UPDATE admin_account SET username=$1,salt=$2,password_hash=$3,generation=generation+1,changed_at=now()",
        [input.username, salt, proof],
      );
      await c.query("DELETE FROM admin_sessions");
      await c.query(
        "INSERT INTO audits(operation,target) VALUES('password.change','admin')",
      );
      return locked.generation + 1;
    });
  });
  const errors: express.ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof Conflict)
      return res
        .status(typeof err.cause === "number" ? err.cause : 429)
        .json({ error: err.message });
    next(err);
  };
  app.use("/api", errors);
  setInterval(() => {
    db.query("DELETE FROM admin_sessions WHERE expires<=now()").catch(() =>
      console.error("Session cleanup failed"),
    );
  }, 3600000).unref();
  return admin;
}
