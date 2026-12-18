// Deployment machine only. Send the verifier (stdout) to init-admin.mjs, never the file.
import { randomBytes, createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
const target = process.argv[2];
if (!target) throw Error("Specify a new private file path");
// 初始化凭据只提交到运维人员明确指定的站点。远程部署必须使用 HTTPS。
const url = new URL(process.env.PUBLIC_URL || "http://127.0.0.1:18493");
if (
  (url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname)
    )) ||
  url.username ||
  url.password ||
  url.href !== url.origin + "/"
)
  throw Error("PUBLIC_URL must be an HTTPS origin or local loopback URL");
const origin = url.origin;
const key = randomBytes(32).toString("hex");
const page =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<meta name="referrer" content="no-referrer">' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action " +
  origin +
  '">' +
  "<title>RelayHub · 首次设置</title><style>" +
  '*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:linear-gradient(145deg,#f3f7ff,#e6f0ff);font:14px/1.7 "Segoe UI","Microsoft YaHei",sans-serif;color:#142340;padding:16px}main{background:white;border:1px solid #dee5f2;width:min(100%,424px);padding:32px;border-radius:18px;box-shadow:0 14px 50px #142c5710}strong{font-size:23px;letter-spacing:-1px}span{color:#265ff1}h1{font-size:20px;margin:22px 0 8px}p,small{color:#526783}button{font:inherit;font-weight:600;border:0;border-radius:8px;width:100%;color:white;background:#265ff1;margin:12px 0;height:44px;cursor:pointer}button:hover{background:#164acb}small{display:block}' +
  "</style></head><body><main><strong>Relay<span>Hub</span></strong>" +
  "<h1>首次设置管理员账号</h1><p>下一步将在 <b>" +
  origin +
  "</b> 设置账号和密码。请在打开页面后 10 分钟内完成。</p>" +
  '<form action="' +
  origin +
  '/api/setup/start" method="post" target="_self"><input type="hidden" name="setup" value="' +
  key +
  '"><button>开始设置 →</button></form>' +
  "<small>此文件仅限本人使用，请勿分享。首次设置完成后自动失效，可删除文件。</small></main></body></html>";
writeFileSync(target, page, { flag: "wx", mode: 0o600 });
process.stdout.write(createHash("sha256").update(key).digest("hex") + "\n");
