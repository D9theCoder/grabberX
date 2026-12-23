// Puts a bug back for one test run, without touching a file: does its rule fail?
//   node .agents/skills/mutation-hunt/scripts/sabotage.mjs <test file> <source file> <text> <replacement> [<source file> <text> <replacement>]...
// `\n` in a text is a line end. PROPERTY_RUNS=20 searches deeper.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const [test, ...rest] = process.argv.slice(2);
if (!test || rest.length === 0 || rest.length % 3 !== 0) {
  console.error("sabotage.mjs <test file> <source file> <text> <replacement> ...");
  process.exit(1);
}
/** Not noticed is 2, and everything that kept the test from saying so is 1. */
const wrong = (message) => {
  console.error(message);
  process.exitCode = 1;
};
const lines = (text) => text.replaceAll("\\n", "\n");
const changes = [];
for (let at = 0; at < rest.length; at += 3) {
  if (!existsSync(join(ROOT, rest[at]))) throw new Error(`No such file: ${rest[at]}`);
  changes.push([rest[at], lines(rest[at + 1]), lines(rest[at + 2])]);
}
const app = test.startsWith("apps/mobile") ? "apps/mobile" : "apps/desktop";
const config = join(ROOT, app, `vitest.sabotage-${process.pid}.tmp.mts`);
writeFileSync(
  config,
  `import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";
const changes = ${JSON.stringify(changes)} as [string, string, string][];
export default mergeConfig(base as never, defineConfig({
  // A cached module would be the one without the change, or keep the change for the next run.
  test: { fsModuleCache: false, experimental: { fsModuleCache: false } } as never,
  plugins: [{ name: "sabotage", enforce: "pre", transform(code: string, id: string) {
    const path = id.replaceAll("\\\\", "/").split("?")[0]!;
    const own = changes.filter(([file]) => path.endsWith("/" + file));
    if (own.length === 0) return;
    let text = code.replaceAll("\\r\\n", "\\n");
    for (const [file, from, to] of own) {
      if (text.split(from).length !== 2) throw new Error("SABOTAGE: the text must be there exactly once in " + file + ": " + from);
      text = text.replace(from, () => to);
    }
    console.error("SABOTAGE: " + path);
    return text;
  } }],
}));
`,
);
try {
  const vitest = join(dirname(createRequire(config).resolve("vitest/package.json")), "vitest.mjs");
  const phone = app === "apps/mobile";
  const { stdout, stderr } = spawnSync(process.execPath, [vitest, "run", "--config", config, phone ? test.slice(app.length + 1) : test], { cwd: phone ? join(ROOT, app) : ROOT, encoding: "utf8", maxBuffer: 1e8 });
  const out = `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;]*m/g, "");
  const text = /SABOTAGE: the text must.*/.exec(out)?.[0];
  const tests = /^\s*Tests\s.*$/m.exec(out)?.[0].trim();
  if (text) wrong(text);
  else if (!tests) wrong(`The tests did not run:\n${out.slice(-2000)}`);
  else {
    for (const line of out.split("\n")) if (/^\s*×|Counterexample|^Caused by/.test(line)) console.log(line.trim().slice(0, 400));
    console.log(tests);
    const noticed = tests.includes("failed");
    console.log(noticed ? "Noticed: a test fails with the bug put back." : "NOT NOTICED: no test failed. The rule is too weak, or the change makes no difference.");
    process.exitCode = noticed ? 0 : 2;
  }
} finally {
  rmSync(config, { force: true });
}
