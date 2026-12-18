import { createConnection } from "node:net";
const s = createConnection("/ipc/runner.sock");
s.on("error", () => process.exit(1));
s.on("close", () => process.exit(0));
s.on("connect", () => {
  s.write(
    JSON.stringify({
      job: "run",
      env: JSON.parse(process.env.RELAYHUB_JOB_ENV || "{}"),
      id: process.argv[2],
      entry: process.argv[3],
    }) + "\n",
  );
  s.pipe(process.stdout);
  process.stdin.pipe(s);
});
process.stdin.on("end", () => s.end());
