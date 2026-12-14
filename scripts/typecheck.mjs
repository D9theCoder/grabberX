import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

// The vendored kit is copied byte for byte and isn't written for this project's strictest option, so what the
// compiler says about its files is dropped. Everything else it says fails the check.
const VENDORED = "apps/desktop/src/components/liquid-glass/";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

/** Fails the check on anything `tsc` says about the app's own files under `config`. */
function check(config) {
  const run = spawnSync(process.execPath, [tsc, "-p", config, "--noEmit", "--pretty", "false"], { encoding: "utf8" });
  if (run.error) throw run.error;

  const reports = [];
  for (const line of `${run.stdout}${run.stderr}`.split(/\r?\n/)) {
    // A diagnostic's further lines are indented.
    if (line.startsWith(" ") && reports.length > 0) reports[reports.length - 1].push(line);
    else if (line) reports.push([line]);
  }
  const own = reports.filter(([first]) => !first.startsWith(VENDORED));
  if (own.length > 0) {
    console.error(`${config}:\n${own.flat().join("\n")}`);
    process.exit(1);
  }
  if (run.status !== 0 && reports.length === 0) process.exit(run.status ?? 1);
}

check("apps/desktop/tsconfig.json");
// What `next build` checks. Without `noUncheckedIndexedAccess` some types narrow differently, so it can fail alone.
check("apps/desktop/tsconfig.build.json");
// The shared package without "dom" or Node types.
check("packages/shared/tsconfig.json");
