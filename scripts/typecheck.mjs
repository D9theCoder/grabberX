import { spawn } from "node:child_process";
import { createRequire } from "node:module";

// The vendored kit is copied byte for byte and isn't written for this project's strictest option, so what the
// compiler says about its files is dropped. Everything else it says fails the check.
const VENDORED = "apps/desktop/src/components/liquid-glass/";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

/** What `tsc` says about the app's own files under `config`, or null when they pass. */
function check(config) {
  return new Promise((resolve, reject) => {
    const run = spawn(process.execPath, [tsc, "-p", config, "--noEmit", "--pretty", "false"], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    run.stdout.setEncoding("utf8").on("data", (text) => (output += text));
    run.stderr.setEncoding("utf8").on("data", (text) => (errors += text));
    run.on("error", reject);
    run.on("close", (status) => {
      const reports = [];
      for (const line of `${output}${errors}`.split(/\r?\n/)) {
        // A diagnostic's further lines are indented.
        if (line.startsWith(" ") && reports.length > 0) reports[reports.length - 1].push(line);
        else if (line) reports.push([line]);
      }
      const own = reports.filter(([first]) => !first.startsWith(VENDORED));
      if (own.length > 0) resolve(`${config}:\n${own.flat().join("\n")}`);
      else resolve(status !== 0 && reports.length === 0 ? `${config}: tsc ended with ${status}` : null);
    });
  });
}

// Side by side: each has a build info file of its own.
const failures = await Promise.all([
  check("apps/desktop/tsconfig.json"),
  // What `next build` checks. Without `noUncheckedIndexedAccess` some types narrow differently, so it can fail alone.
  check("apps/desktop/tsconfig.build.json"),
  // The shared package without "dom" or Node types.
  check("packages/shared/tsconfig.json"),
]);
for (const failure of failures) if (failure) console.error(failure);
if (failures.some(Boolean)) process.exit(1);
