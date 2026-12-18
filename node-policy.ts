import { z } from "zod";
import { defaults } from "./drivers.ts";
import { Problem } from "./providers.ts";

// 两端都校验固定只读工具集。节点不接受远程命令、SQL、凭据或目标地址。
const readOnly: Record<string, string[]> = {
  mysql: ["list_tables", "describe_table", "select_rows"],
  redis: ["ping", "scan", "type", "ttl", "get"],
  ssh: ["uptime", "disk", "memory", "load"],
};
export const offerSchema = z
  .object({
    kind: z.enum(["mysql", "redis", "ssh"]),
    alias: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    label: z.string().trim().min(1).max(48),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    tools: z.array(z.string()).min(1).max(5),
  })
  .strict()
  .refine(
    (x) =>
      x.tools.every((t) => readOnly[x.kind].includes(t)) &&
      new Set(x.tools).size === x.tools.length,
  );
export type Offer = z.infer<typeof offerSchema>;
export function definitions(offer: Offer) {
  return offer.tools.map((name) => {
    const t = defaults[offer.kind].defs.find((x) => x.name === name);
    if (!t) throw new Problem("节点工具不受支持");
    const inputSchema = structuredClone(t.inputSchema) as any;
    delete inputSchema.properties.connection;
    inputSchema.required = (inputSchema.required || []).filter(
      (n: string) => n !== "connection",
    );
    return { ...t, inputSchema };
  });
}
