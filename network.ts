// Shared by the browser and gateway. Network scope never comes from an Agent.
export type Network = "private" | "public";
export const isV4 = (host: string) =>
  /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host) &&
  host.split(".").every((x) => Number(x) <= 255);
export function networkOf(host: string): Network {
  const [a, b] = host.split(".").map(Number);
  return isV4(host) &&
    (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
    ? "private"
    : "public";
}
export const networkLabel = (n: Network) => (n === "private" ? "内网" : "公网");
