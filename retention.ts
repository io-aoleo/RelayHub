// 仅接受整天，避免空值、负数或小数意外缩短历史记录的保留时间。
export function retentionDays(
  name: "CALL_LOG_RETENTION_DAYS" | "REQUEST_RETENTION_DAYS",
) {
  const value = process.env[name] ?? "30";
  if (!/^[1-9]\d{0,3}$/.test(value) || Number(value) > 3650) {
    throw Error(name + " must be an integer from 1 to 3650");
  }
  return Number(value);
}
