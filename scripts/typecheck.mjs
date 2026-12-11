import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

// The vendored kit is copied byte for byte and isn't written for this project's strictest option, so what the
// compiler says about its files is dropped. Everything else it says fails the check.
const VENDORED = "src/components/liquid-glass/";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const run = spawnSync(process.execPath, [tsc, "--noEmit", "--pretty", "false"], { encoding: "utf8" });
if (run.error) throw run.error;

const reports = [];
for (const line of `${run.stdout}${run.stderr}`.split(/\r?\n/)) {
  // A diagnostic's further lines are indented.
  if (line.startsWith(" ") && reports.length > 0) reports[reports.length - 1].push(line);
  else if (line) reports.push([line]);
}
const own = reports.filter(([first]) => !first.startsWith(VENDORED));
if (own.length > 0) {
  console.error(own.flat().join("\n"));
  process.exit(1);
}
if (run.status !== 0 && reports.length === 0) process.exit(run.status ?? 1);
