import type pg from "pg";
import { z } from "zod";
import { seal, unseal } from "./connections.ts";
import { id, Problem, type Item } from "./providers.ts";

const input = z
  .array(
    z.object({
      kind: z.enum(["env", "bearer", "header"]),
      name: z.string().trim().min(1).max(64),
      value: z.string().max(2048).default(""),
    }),
  )
  .max(12);
export type Binding = z.infer<typeof input>[number];

function validate(row: Binding, host: boolean) {
  if (host) {
    // 不允许覆盖容器入口、动态链接器、解释器及进程运行参数，宿主机还会独立校验。
    if (
      row.kind !== "env" ||
      !/^[A-Z][A-Z0-9_]*$/.test(row.name) ||
      /^(PATH$|HOME$|SHELL$|ENV$|IFS$|BASH|LD_|NODE|PYTHON|DOCKER|RELAYHUB|GLIBC|GCONV|LC_|LANG$|TZ$|TMP|MALLOC)/.test(
        row.name,
      )
    )
      throw new Problem("请使用大写业务变量名，不能覆盖系统或运行时变量");
  } else if (row.kind === "bearer") {
    if (row.name !== "Authorization" || /\s/.test(row.value))
      throw new Problem("请填写不含空格的 Bearer 令牌");
  } else if (
    row.kind !== "header" ||
    !/^X-[A-Za-z0-9-]+$/i.test(row.name) ||
    /^X-(?:Forwarded|Real-|Original-|Rewrite-|HTTP-|Method-|Host|Accel-|Envoy-|Proxy-)/i.test(
      row.name,
    )
  ) {
    throw new Problem("自定义请求头需以 X- 开头，不能修改代理路由");
  }
  if (
    /[\x00-\x1f\x7f]/.test(row.value) ||
    (!host && /[^\x20-\x7e]/.test(row.value)) ||
    row.value.trim() !== row.value
  )
    throw new Problem(
      "配置值不能有首尾空白或控制字符，请求头只支持可打印 ASCII",
    );
}

// 以资源和配置版本共同绑定密文，避免并发换密钥时将新凭据交给旧地址或旧代码。
export async function loadBindings(
  db: pg.Pool,
  item: Item,
): Promise<Binding[]> {
  if (!item.bindingId) return [];
  const row = (
    await db.query(
      "select encrypted from runtime_configs where resource=$1 and revision=$2",
      [item.id, item.bindingId],
    )
  ).rows[0];
  if (!row) throw new Problem("凭据已变更，请刷新后重试");
  return input.parse(
    await unseal(item.bindingId, "runtime:" + item.id, row.encrypted),
  );
}
export async function prepareBindings(
  db: pg.Pool,
  item: Item,
  prev: Item | undefined,
  raw: unknown,
) {
  const values = input.parse(raw ?? prev?.bindings ?? []);
  const same =
    prev &&
    prev.url === item.url &&
    prev.artifact === item.artifact &&
    prev.entry === item.entry &&
    JSON.stringify(prev.domains || []) === JSON.stringify(item.domains || []);
  const existing = same && values.length ? await loadBindings(db, prev) : [];
  const names = new Set<string>();
  for (const row of values) {
    const key = row.name.toLowerCase();
    if (names.has(key)) throw new Problem("配置名称不能重复");
    names.add(key);
    if (!row.value) {
      const old = existing.find(
        (x) => x.name === row.name && x.kind === row.kind,
      );
      if (!old)
        throw new Problem(
          "新增配置、换地址、换入口或换包时，请重新填写凭据或移除该项",
        );
      row.value = old.value;
    }
    validate(row, item.mode === "host");
  }
  if (Buffer.byteLength(JSON.stringify(values)) > 12000)
    throw new Problem("运行配置超过 12 KB");
  if (values.length) {
    item.bindings = values.map(({ kind, name }) => ({ kind, name }));
    item.bindingId =
      JSON.stringify(values) === JSON.stringify(existing)
        ? prev!.bindingId
        : id();
  }
  return values;
}
export async function persistBindings(
  c: pg.PoolClient,
  item: Item,
  values: Binding[],
) {
  if (!item.bindingId) {
    await c.query("delete from runtime_configs where resource=$1", [item.id]);
    return;
  }
  await c.query(
    `insert into runtime_configs(resource,revision,encrypted) values($1,$2,$3)
    on conflict(resource) do update set revision=excluded.revision,encrypted=excluded.encrypted`,
    [
      item.id,
      item.bindingId,
      await seal(item.bindingId, "runtime:" + item.id, values),
    ],
  );
}
