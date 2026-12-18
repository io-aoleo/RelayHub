import { networkLabel } from "./network.ts";
import { z } from "zod";
import { connector, operations } from "./drivers.ts";
import { Problem, type Item } from "./providers.ts";
import type { Profile } from "./connections.ts";
type Def = Item["defs"][number];
const tools = z.array(z.string().min(1).max(64)).min(1).max(500);
const identifier = z.string().regex(/^[a-f0-9]{32}$/);
export const scopeSchema = z.record(
  identifier,
  z
    .object({
      tools: tools.optional(),
      environments: z.record(identifier, tools).optional(),
    })
    .strict(),
);
export type Agent = {
  id: string;
  name: string;
  grants: string[];
  lazy: boolean;
  scope: z.infer<typeof scopeSchema>;
  expires?: string;
};
export function verifyScope(
  resources: Item[],
  profiles: Profile[],
  scope: Agent["scope"],
) {
  for (const [key, access] of Object.entries(scope)) {
    const item = resources.find((r) => r.id === key && r.kind === "service");
    if (!item) throw new Problem("存在未授权的服务");
    const valid = (names: string[] | undefined) =>
      names?.length && names.every((n) => item.tools.includes(n));
    if (connector(item)) {
      const entries = Object.entries(access.environments || {});
      if (
        item.ns === "ssh" &&
        entries.some(
          ([pid, names]) =>
            !profiles.find((p) => p.id === pid)?.operations &&
            names.some((n) => operations.some((op) => op.name === n)),
        )
      )
        throw new Problem("该连接尚未安装运维组件");
      if (
        access.tools ||
        !entries.length ||
        !entries.every(
          ([pid, names]) =>
            profiles.some((p) => p.resource === key && p.id === pid) &&
            valid(names),
        )
      )
        throw new Problem("请为每个环境选择允许的工具");
    } else if (access.environments || !valid(access.tools))
      throw new Problem("请选择允许的工具");
  }
  if (resources.some((i) => connector(i) && !scope[i.id]))
    throw new Problem("请先明确授权环境和工具");
}
export function permits(a: Agent, i: Item, name: string, profileId?: string) {
  if (!a.grants.includes(i.id)) return false;
  const access = a.scope[i.id];
  if (connector(i))
    return !!profileId && !!access?.environments?.[profileId]?.includes(name);
  // 旧的整组授权不自动获得写能力，必须明确勾选节点的 file_write。
  if (i.mode === "node" && name === "file_write")
    return !!access?.tools?.includes(name);
  return !access || !!access.tools?.includes(name);
}
function hub(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): Def {
  return {
    name: "hub__" + name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
  };
}
const ns = { mcp: { type: "string", description: "服务标识，例如 mysql" } };
const directory = [
  hub(
    "search_tools",
    "跨服务搜索已授权的工具名、用途和环境。根据结果的 mcp 查看完整定义。",
    {
      query: { type: "string", minLength: 1, maxLength: 128 },
      cursor: { type: "integer", minimum: 0, maximum: 100000 },
    },
    ["query"],
  ),
  hub(
    "list_mcps",
    "列出已授权的 MCP 服务、用途、可用环境及网络类型。private 表示网关侧内网，public 表示公网。可按内网或公网搜索。",
    { query: { type: "string", maxLength: 128 } },
  ),
  hub("get_mcp", "读取指定 MCP 的用途、使用指南、环境和授权工具名。", ns, [
    "mcp",
  ]),
  hub(
    "list_tools",
    "按 MCP 查看获准工具的参数定义。若有 nextCursor，传入 cursor 继续读取。",
    { ...ns, cursor: { type: "integer", minimum: 0, maximum: 100000 } },
    ["mcp"],
  ),
];
const dispatch = hub(
  "call_tool",
  "按需调用 hub__list_tools 返回的完整工具名，arguments 必须符合其 inputSchema。",
  { name: { type: "string", maxLength: 64 }, arguments: { type: "object" } },
  ["name", "arguments"],
);
export function buildCatalog(
  agent: Agent,
  items: Item[],
  profiles: Profile[],
  skillTools: Def[],
) {
  const allowed = items.filter(
    (i) => i.status === "live" && agent.grants.includes(i.id),
  );
  const grantedSkills = allowed.filter((i) => i.kind === "skill");
  const mcps = allowed
    .filter((i) => i.kind === "service")
    .map((i) => {
      const candidates = profiles.filter(
        (p) =>
          p.resource === i.id &&
          p.enabled &&
          i.tools.some((t) => permits(agent, i, t, p.id)),
      );
      const tools: Def[] = i.defs.flatMap((t) => {
        const name = i.ns + "__" + t.name;
        if (!connector(i))
          return permits(agent, i, t.name) ? [{ ...t, name }] : [];
        const eligible = candidates.filter(
          (p) =>
            permits(agent, i, t.name, p.id) &&
            (i.ns !== "ssh" ||
              p.operations ||
              !operations.some((op) => op.name === t.name)),
        );
        const aliases = eligible.map((p) => p.alias);
        const description =
          "连接由 RelayHub 网关发起。可选环境为 " +
          eligible
            .map((p) => p.alias + "（" + networkLabel(p.network) + "）")
            .join("、") +
          "。";
        if (!aliases.length) return [];
        const properties = t.inputSchema.properties as Record<string, any>;
        return [
          {
            ...t,
            name,
            inputSchema: {
              ...t.inputSchema,
              properties: {
                ...properties,
                connection: {
                  ...properties.connection,
                  description,
                  enum: aliases,
                },
              },
            },
          },
        ];
      });
      const info = {
        mcp: i.ns,
        title: i.name,
        description: i.desc,
        version: i.ver,
        toolCount: tools.length,
        ...(connector(i)
          ? {
              environments: candidates.map((p) => ({
                connection: p.alias,
                label: p.label,
                network: p.network,
                networkLabel: networkLabel(p.network),
                tools: tools
                  .filter((t) =>
                    (t.inputSchema.properties as any).connection.enum.includes(
                      p.alias,
                    ),
                  )
                  .map((t) => t.name),
              })),
            }
          : {}),
      };
      return { info, guide: i.guide || i.desc, tools, item: i, candidates };
    })
    .filter((m) => m.tools.length);
  const direct = mcps.flatMap((m) => m.tools);
  // 依赖不自动扩权。只把工具和下游技能均已可用的技能放进 Agent 目录。
  const ready = new Set(direct.map((t) => t.name));
  let changed = true;
  while (changed) {
    changed = false;
    for (const skill of grantedSkills) {
      const key = "skill:" + skill.ns;
      if (!ready.has(key) && skill.dependencies?.some((d) => !ready.has(d)))
        continue;
      if (!ready.has(key)) {
        ready.add(key);
        changed = true;
      }
    }
  }
  const skills = grantedSkills.filter((i) => ready.has("skill:" + i.ns));
  const blocked = grantedSkills
    .filter((i) => !ready.has("skill:" + i.ns))
    .map((i) => ({
      name: i.name,
      missing: i.dependencies!.filter((d) => !ready.has(d)),
    }));
  const tools = [
    ...directory,
    ...(agent.lazy ? [dispatch] : direct),
    ...(skills.length ? skillTools : []),
  ].sort((a, b) => a.name.localeCompare(b.name));
  return { agent, skills, tools, mcps, direct, blocked };
}
export function describe(
  cat: ReturnType<typeof buildCatalog>,
  name: string,
  args: Record<string, unknown>,
) {
  if (name === "hub__search_tools") {
    const terms = String(args.query).toLowerCase().trim().split(/\s+/);
    const matches = cat.mcps.flatMap(({ info, tools }) =>
      tools
        .filter((t) => {
          const haystack = [
            info.title,
            info.description,
            t.name,
            t.description,
            JSON.stringify(
              (t.inputSchema.properties as any)?.connection?.enum || [],
            ),
          ]
            .join(" ")
            .toLowerCase();
          return terms.every((s) => haystack.includes(s));
        })
        .map((t) => ({
          mcp: info.mcp,
          name: t.name,
          description: t.description?.slice(0, 512),
        })),
    );
    const offset = Number(args.cursor || 0);
    return {
      total: matches.length,
      tools: matches.slice(offset, offset + 20),
      ...(matches.length > offset + 20 ? { nextCursor: offset + 20 } : {}),
    };
  }
  if (name === "hub__list_mcps") {
    const q = String(args.query || "").toLowerCase();
    return cat.mcps
      .map((m) => m.info)
      .filter((m) =>
        (
          m.mcp +
          m.title +
          m.description +
          (m.environments || [])
            .map((e) => e.networkLabel + e.network + e.label + e.connection)
            .join(" ")
        )
          .toLowerCase()
          .includes(q),
      );
  }
  const m = cat.mcps.find((m) => m.info.mcp === args.mcp);
  if (!m) throw new Problem("服务未授权或已停用");
  if (name === "hub__get_mcp")
    return { ...m.info, guide: m.guide, tools: m.tools.map((t) => t.name) };
  const offset = Number(args.cursor || 0);
  return {
    tools: m.tools.slice(offset, offset + 20),
    ...(offset + 20 < m.tools.length ? { nextCursor: offset + 20 } : {}),
  };
}

export function checkDependencies(item: Item, others: Item[]) {
  const deps = new Map<string, string[]>();
  for (const i of [...others.filter((x) => x.id !== item.id), item]) {
    if (i.kind === "skill") deps.set("skill:" + i.ns, i.dependencies || []);
    else for (const t of i.tools) deps.set(i.ns + "__" + t, []);
  }
  const exploring = new Set<string>(),
    done = new Set<string>();
  function visit(key: string) {
    if (exploring.has(key)) throw new Problem("技能依赖不能形成循环");
    if (done.has(key)) return;
    if (!deps.has(key)) throw new Problem("依赖已移除，请检查 " + key);
    exploring.add(key);
    for (const next of deps.get(key)!) visit(next);
    exploring.delete(key);
    done.add(key);
  }
  visit("skill:" + item.ns);
}
