export const statuses = { live: "运行中", idle: "已停用", error: "异常" };
export const names = {
  home: "概览",
  market: "应用市场",
  finder: "工具搜索",
  nodes: "内网节点",
  service: "MCP 服务",
  skill: "Skills",
  agent: "Agent 接入",
  log: "调用日志",
  health: "健康检查",
  approvals: "待确认",
  xhs: "小红书账号",
  settings: "系统设置",
};
export const stamp = () => Date.now();
export const uid = () => Math.random().toString(36).slice(2, 10);
export const clock = (t) =>
  new Date(t).toLocaleString("sv-SE").replace("T", " ");
export function ago(t) {
  const n = Math.floor((stamp() - t) / 60000);
  return n < 1
    ? "刚刚"
    : n < 60
      ? n + " 分钟前"
      : n < 1440
        ? Math.floor(n / 60) + " 小时前"
        : Math.floor(n / 1440) + " 天前";
}
export function validURL(str) {
  try {
    let u = new URL(str);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      !!u.hostname
    );
  } catch {
    return false;
  }
}
export const qualified = (item, t) => item.ns + "__" + t;
export const label = (item) =>
  item.kind === "skill"
    ? "Skill"
    : item.mode === "node"
      ? "内网节点"
      : item.mode === "remote"
        ? "远程接入"
        : "本地上传";
export const skillTools = ["hub__list_skills", "hub__read_skill"];
export const isConnector = (i) =>
  i.mode === "builtin" && ["ssh", "mysql", "redis", "xhs"].includes(i.ns);
// 与网关一致，历史整组授权不包含节点的直接写入。
export const defaultTools = (i) =>
  i.mode === "node" ? i.tools.filter((t) => t !== "file_write") : i.tools;
export const routesFor = (agent, items, profiles = []) => {
  const granted = items.filter(
    (i) => agent?.grants.includes(i.id) && i.status === "live",
  );
  const names = granted
    .filter((i) => i.kind === "service")
    .flatMap((i) => {
      const x = agent.scope?.[i.id];
      const visible = i.tools.filter((t) =>
        isConnector(i)
          ? profiles.some(
              (p) =>
                p.enabled &&
                p.resource === i.id &&
                x?.environments?.[p.id]?.includes(t),
            )
          : (x ? x.tools : defaultTools(i))?.includes(t),
      );
      return visible.map((t) => qualified(i, t));
    });
  const ready = new Set(names);
  const skills = granted.filter((i) => i.kind === "skill");
  let before;
  do {
    before = ready.size;
    for (const skill of skills) {
      if ((skill.dependencies || []).every((d) => ready.has(d)))
        ready.add("skill:" + skill.ns);
    }
  } while (ready.size !== before);
  return [
    "hub__list_mcps",
    "hub__search_tools",
    "hub__get_mcp",
    "hub__list_tools",
    ...(agent?.lazy ? ["hub__call_tool"] : names),
    ...(skills.some((i) => ready.has("skill:" + i.ns)) ? skillTools : []),
  ].sort();
};

export const toolsFor = (i, p) => {
  if (!isConnector(i) || i.ns !== "ssh" || p.operations) return i;
  const tools = i.tools.filter((n) =>
    ["uptime", "load", "memory", "disk"].includes(n),
  );
  return { ...i, tools, defs: i.defs.filter((t) => tools.includes(t.name)) };
};
