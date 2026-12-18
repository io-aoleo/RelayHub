import { guide } from "./build-guide.mjs";
import { build } from "esbuild";
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
} from "node:fs";
const target = process.argv[2] || "dist";
mkdirSync(target, { recursive: true });
const font = (family, path, weight) =>
  "@font-face{font-family:" +
  family +
  ";font-weight:" +
  weight +
  ';font-display:swap;src:url("data:font/woff2;base64,' +
  read("node_modules/" + path).toString("base64") +
  '") format("woff2")}';
const fonts =
  font(
    "Manrope",
    "@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2",
    "200 800",
  ) +
  font(
    "Plex",
    "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
    "400",
  );
const notices = [
  "@fontsource-variable/manrope",
  "@fontsource/ibm-plex-mono",
  "react",
  "react-dom",
  "scheduler",
  "lucide-react",
  "simple-icons",
  "fflate",
  "yaml",
]
  .map(
    (pkg) =>
      pkg +
      "\n" +
      read(
        "node_modules/" +
          pkg +
          "/LICENSE" +
          (pkg === "simple-icons" ? ".md" : ""),
        "utf8",
      ),
  )
  .join("\n\n");
const licenses =
  "<!-- Third party notices\n" + notices.replaceAll("--", "- -") + "\n-->";
const js = await build({
  entryPoints: ["main.jsx"],
  loader: { ".py": "text" },
  bundle: true,
  minify: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const head =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>RelayHub</title><style>' +
  fonts +
  read("styles.css", "utf8") +
  "</style></head>";
write(
  target + "/index.html",
  head +
    '<body><div id="root"></div><script>' +
    js.outputFiles[0].text.replaceAll("</script", "<\\/script") +
    "</script></body></html>" +
    licenses,
);
write(
  target + "/architecture.html",
  read("architecture.html", "utf8").replace("/*FONTS*/", fonts) + licenses,
);

guide(target);
