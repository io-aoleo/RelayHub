import type pg from "pg";
import express, { type Router } from "express";
import { z } from "zod";
import { id, Problem } from "./providers.ts";
import { newAccount } from "./auth.ts";

export type Space = {
  id: string;
  enabled: boolean;
  db: pg.Pool;
  router: Router;
  admin?: Router;
};
type Start = (space: Space) => Promise<void>;
const keys = z.string().regex(/^[a-f0-9]{32}$/);

// 一个共享连接池，每次从池里取连接时只允许访问当前工作区，禁止回退到 public 表。
export async function workspaces(pool: pg.Pool, start: Start) {
  const root = (await pool.query("select current_schema() as name")).rows[0]
    .name;
  const paths = new WeakMap<pg.PoolClient, string>();
  function scoped(key: string) {
    const schema = key ? "rh_" + keys.parse(key) : root;
    async function connect() {
      const c = await pool.connect();
      try {
        if (paths.get(c) !== schema) {
          await c.query(
            "select set_config('search_path',quote_ident($1),false)",
            [schema],
          );
          paths.set(c, schema);
        }
        return c;
      } catch (e) {
        c.release(true);
        throw e;
      }
    }
    return {
      connect,
      async query(sql: string, args?: unknown[]) {
        const c = await connect();
        try {
          return await c.query(sql, args);
        } finally {
          c.release();
        }
      },
    } as unknown as pg.Pool;
  }
  const main = scoped("");
  await main.query(
    `create table if not exists workspaces(id text primary key,username text not null unique,enabled boolean not null,created timestamptz default now())`,
  );
  const active = new Map<string, Space>();
  async function load(key: string, enabled: boolean) {
    const space: Space = {
      id: key,
      db: key ? scoped(key) : main,
      router: express.Router(),
      enabled,
    };
    await start(space);
    return space;
  }
  const primary = await load("", true);
  active.set("", primary);
  for (const row of (await main.query("select id,enabled from workspaces"))
    .rows)
    active.set(row.id, await load(row.id, row.enabled));
  // 登录后用户名不可更改，工作区 ID 只用于选库。每次请求仍在对应库核验会话或令牌。
  const dispatch: express.RequestHandler = async (req, res, next) => {
    let key = "";
    if (req.path === "/api/login" && typeof req.body?.username === "string") {
      key =
        (
          await main.query("select id from workspaces where username=$1", [
            req.body.username.trim(),
          ])
        ).rows[0]?.id || "";
    } else if (req.path.startsWith("/api/v1/")) {
      key =
        req.headers.cookie?.match(/(?:^|;\s*)relayhub=([a-f0-9]{32})\./)?.[1] ||
        "";
    } else {
      key =
        req.path.match(/^\/w\/([a-f0-9]{32})\/(?:mcp|node)(?:\/|$)/)?.[1] || "";
    }
    const space = active.get(key);
    if (!space?.enabled)
      return res.status(401).json({ error: "账号或凭据不可用" });
    space.router(req, res, next);
  };
  // 账号目录只挂在主管理员路由上。每个子账号使用独立的口令、会话与数据库对象。
  const admin = primary.admin!;
  await main.query(`create table if not exists backup_plan(
   singleton boolean primary key default true check(singleton), enabled boolean not null default false,
   hour int not null default 19, keep int not null default 7, requested boolean not null default false,
   running boolean not null default false, attempt timestamptz,success boolean, filename text
 );
 insert into backup_plan(singleton) values(true) on conflict do nothing;`);
  const plan = async () =>
    (await main.query("select * from backup_plan")).rows[0];
  admin.get("/backup", async (_, res) => res.json(await plan()));
  admin.post("/backup", async (req, res) => {
    const input = z
      .union([
        z.object({ run: z.literal(true) }),
        z.object({
          enabled: z.boolean(),
          hour: z.number().int().min(0).max(23),
          keep: z.number().int().min(1).max(90),
        }),
      ])
      .parse(req.body);
    if ("run" in input)
      await main.query("update backup_plan set requested=true");
    else
      await main.query("update backup_plan set enabled=$1,hour=$2,keep=$3", [
        input.enabled,
        input.hour,
        input.keep,
      ]);
    await main.query(
      "insert into audits(operation,target) values('backup.plan','system')",
    );
    res.json(await plan());
  });
  const members = async () =>
    (
      await main.query(
        "select id,username,enabled,created from workspaces order by created",
      )
    ).rows;
  admin.get("/workspaces", async (_, res) => res.json(await members()));
  let creating = false;
  admin.post("/workspaces", async (req, res) => {
    if (creating) throw new Problem("正在初始化工作区，请稍后再试");
    creating = true;
    try {
      const { username, salt, proof } = await newAccount(req.body);
      if (
        (
          await main.query(
            "select username from admin_account where username=$1 union all select username from workspaces where username=$1",
            [username],
          )
        ).rowCount
      )
        throw new Problem("账号已存在");
      const key = id();
      // 先初始化新的空库，成功后才发布登录入口。初始化失败的空库不对外提供服务。
      await main.query("create schema rh_" + key);
      const space = await load(key, false);
      await space.db.query(
        "update admin_account set username=$1,salt=$2,password_hash=$3,generation=1,changed_at=now()",
        [username, salt, proof],
      );
      await space.db.query("update hub set workspace=$1", [
        username.slice(0, 24),
      ]);
      await main.query(
        "insert into workspaces(id,username,enabled) values($1,$2,true)",
        [key, username],
      );
      active.set(key, space);
      space.enabled = true;
      await main.query(
        "insert into audits(operation,target) values('workspace.create',$1)",
        [key],
      );
      res.json(await members());
    } finally {
      creating = false;
    }
  });
  admin.post("/workspaces/:id", async (req, res) => {
    const key = keys.parse(req.params.id),
      space = active.get(key),
      enabled = z.boolean().parse(req.body.enabled);
    if (!space) throw new Problem("工作区不存在");
    await main.query("update workspaces set enabled=$2 where id=$1", [
      key,
      enabled,
    ]);
    space.enabled = enabled;
    if (!enabled) await space.db.query("delete from admin_sessions");
    await main.query("insert into audits(operation,target) values($1,$2)", [
      enabled ? "workspace.enable" : "workspace.disable",
      key,
    ]);
    res.json(await members());
  });
  return { dispatch, main };
}
