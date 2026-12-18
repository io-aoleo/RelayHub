import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { unzipSync } from "fflate";
const escape = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const inline = (s) =>
  escape(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(
      /\[([^\]]+)\]\((https:\/\/[^)]+|samples\/[^)]+)\)/g,
      '<a href="$2">$1</a>',
    );
export function guide(target) {
  const md = readFileSync("MCP-IMPORT.md", "utf8")
    .trim()
    .replace(/\r\n/g, "\n");
  const sections = md.split("\n## ");
  const intro = sections.shift().split("\n\n")[1];
  let nav = "",
    content = "";
  for (const section of sections) {
    const [header, ...blocks] = section.trim().split("\n\n");
    const num = header.slice(0, 2),
      title = header.slice(3);
    nav +=
      '<a href="#s' +
      num +
      '"><span>' +
      num +
      "</span>" +
      escape(title) +
      "</a>";
    content +=
      '<section id="s' +
      num +
      '"><h2><span>' +
      num +
      "</span>" +
      escape(title) +
      "</h2>";
    for (const block of blocks) {
      if (block.startsWith("- "))
        content +=
          "<ul>" +
          block
            .split("\n")
            .map((line) => "<li>" + inline(line.slice(2)) + "</li>")
            .join("") +
          "</ul>";
      else if (block.startsWith("\x60\x60\x60"))
        content +=
          "<pre>" +
          escape(block.split("\n").slice(1, -1).join("\n")) +
          "</pre>";
      else content += "<p>" + inline(block) + "</p>";
    }
    content += "</section>";
  }
  const html = readFileSync("guide-template.html", "utf8")
    .replace("<!--menu-->", () => nav)
    .replace("<!--intro-->", () => inline(intro))
    .replace("<!--body-->", () => content);
  writeFileSync(target + "/mcp-import.html", html);
  copyFileSync("MCP-IMPORT.md", target + "/MCP-IMPORT.md");
  mkdirSync(target + "/samples", { recursive: true });
  for (const name of ["time", "count"]) {
    const file = "samples/" + name + ".zip";
    const files = unzipSync(readFileSync(file));
    const expected =
      name === "time"
        ? ["index.js", "package.json", "package-lock.json"]
        : ["main.py"];
    if (
      Object.keys(files).length !== expected.length ||
      expected.some(
        (key) =>
          !files[key] ||
          !readFileSync("samples/" + name + "/" + key).equals(files[key]),
      )
    )
      throw Error("Sample archive out of sync: " + name);
    copyFileSync(file, target + "/" + file);
  }
}
