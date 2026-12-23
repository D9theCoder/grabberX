// Mutation tests in a copy of the code, and what their report says. `node .agents/skills/mutation-hunt/scripts/mutants.mjs` shows the commands.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const STRYKER = "10.2.0";
const STRYKER_BIN = "node_modules/@stryker-mutator/core/bin/stryker.js";
const HELP = `node .agents/skills/mutation-hunt/scripts/mutants.mjs <command>

  lab <folder>                      copy the code there (again: only what changed) and install Stryker in the copy
  run <folder> <name> --app desktop|mobile --mutate <glob>... [--tests <glob>...] [--runs 0.15] [--at-once 12]
                                    break the files, write <folder>/reports/<name>.json
  survivors <report> [text]         the breaks no test noticed, by file; [text] picks files
  cover <report> [text]             which example tests can go: the smallest set that notices all that is noticed now
  only <report> <text>              what a test alone notices, for tests whose name or file holds [text]`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { app: { type: "string", default: "desktop" }, mutate: { type: "string", multiple: true }, tests: { type: "string", multiple: true }, runs: { type: "string", default: "0.15" }, "at-once": { type: "string" } },
});
const [command, target, text = ""] = positionals;
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

function lab(folder) {
  const to = resolve(folder);
  const inside = relative(ROOT, to);
  if (!inside.startsWith("..") && !isAbsolute(inside)) fail("The lab must be outside the repository: its root is also the media root.");
  const listed = execFileSync("git", ["ls-files", "-coz", "--exclude-standard"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1e8 }).split("\0");
  const files = listed.filter((file) => file && existsSync(join(ROOT, file)) && !file.startsWith(".claude/"));
  const list = join(to, ".lab-files.json");
  const before = existsSync(list) ? JSON.parse(readFileSync(list, "utf8")) : [];
  let changed = 0;
  let lockChanged = false;
  for (const file of before) if (!files.includes(file)) rmSync(join(to, file), { force: true });
  for (const file of files) {
    const [from, copy] = [join(ROOT, file), join(to, file)];
    if (existsSync(copy) && readFileSync(from).equals(readFileSync(copy))) continue;
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(from, copy);
    changed += 1;
    lockChanged ||= file === "package-lock.json";
  }
  writeFileSync(list, JSON.stringify(files));
  console.log(`${changed} of ${files.length} files copied to ${to}`);
  if (existsSync(join(to, STRYKER_BIN)) && !lockChanged) return;
  const npm = (command) => spawnSync(`npm ${command} --ignore-scripts --no-audit --no-fund --prefer-offline`, { cwd: to, shell: true, stdio: "inherit" }).status === 0 || fail("npm failed");
  npm("ci");
  npm(`i --no-save --force @stryker-mutator/core@${STRYKER} @stryker-mutator/vitest-runner@${STRYKER}`);
}

/** The links in `node_modules` lead to the lab's own files, not to the broken ones in Stryker's sandbox, so the shared code needs aliases. */
const vitestConfig = (app, tests) => `import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replaceAll("\\\\", "/");
export default defineConfig({
  root: here("../.."),
  resolve: {
    alias: [
      { find: /^@grabberx\\/shared\\/(lib|gallery)\\/(.*)$/, replacement: here("../../packages/shared/src") + "/$1/$2.ts" },
      { find: /^@grabberx\\/shared\\/testing\\/(.*)$/, replacement: here("../../packages/shared/testing") + "/$1.ts" },${app === "desktop" ? `
      { find: "server-only", replacement: here("./src/test/server-only.ts") },
      { find: /^@\\/(.*)$/, replacement: here("./src/") + "$1" },` : ""}
    ],
  },
  test: {
    environment: "node",
    env: { PROVE: "2", GATHER_GALLERY_DL: "no-gallery-dl-in-tests.exe" },
    setupFiles: [here("./guard.cjs")],
    include: ${JSON.stringify(tests)},
  },
});
`;

function run(folder, name) {
  if (!name || !values.mutate) fail(HELP);
  const [to, app] = [resolve(folder), values.app];
  const tests = values.tests ?? (app === "desktop" ? ["apps/desktop/src/**/*.test.ts", "packages/shared/src/**/*.test.ts"] : ["apps/mobile/src/**/*.test.ts"]);
  copyFileSync(join(HERE, "guard.cjs"), join(to, "apps", app, "guard.cjs"));
  writeFileSync(join(to, "apps", app, `vitest.${name}.mts`), vitestConfig(app, tests));
  const config = {
    testRunner: "vitest",
    plugins: ["@stryker-mutator/vitest-runner"],
    vitest: { configFile: `apps/${app}/vitest.${name}.mts`, related: false },
    mutate: [...values.mutate, "!**/*.test.ts"],
    // A changed word or an emptied list is noticed by nothing but a copy of itself.
    mutator: { excludedMutations: ["StringLiteral", "ObjectLiteral", "ArrayDeclaration"] },
    coverageAnalysis: "perTest",
    // Every test that notices, not only the first: \`cover\` needs them all.
    disableBail: true,
    ignoreStatic: true,
    concurrency: Number(values["at-once"] ?? Math.max(2, Math.floor(cpus().length * 0.6))),
    reporters: ["json", "progress-append-only"],
    jsonReporter: { fileName: `reports/${name}.json` },
    tempDirName: `.stryker-${name}`,
    ignorePatterns: ["build", "docs", "release", "reports", ".stryker-*", ".agents", "apps/desktop/e2e", app === "desktop" ? "apps/mobile" : "apps/desktop", "apps/mobile/modules/*/android", "apps/mobile/assets"],
    thresholds: { break: null },
    timeoutMS: 10_000,
    dryRunTimeoutMinutes: 15,
  };
  writeFileSync(join(to, `stryker.${name}.json`), JSON.stringify(config, null, 2));
  process.exitCode = spawnSync(process.execPath, [STRYKER_BIN, "run", `stryker.${name}.json`], { cwd: to, stdio: "inherit", env: { ...process.env, PROPERTY_RUNS: values.runs } }).status ?? 1;
}

function read(report) {
  const json = JSON.parse(readFileSync(report, "utf8"));
  const tests = new Map();
  for (const [file, { tests: own }] of Object.entries(json.testFiles)) for (const { id, name } of own) tests.set(id, { file: file.replaceAll("\\", "/").replace(/^.*?(?=apps\/|packages\/|electron\/)/, ""), name });
  const mutants = Object.entries(json.files).flatMap(([file, { source, mutants: own }]) => {
    const lines = source.split("\n");
    return own.map(({ status, location: { start, end }, replacement = "", killedBy = [], coveredBy = [] }) => {
      const was = lines[start.line - 1].slice(start.column - 1, end.line === start.line ? end.column - 1 : undefined).trim();
      return { file, status, killedBy, coveredBy, line: start.line, text: `${start.line}: ${was.slice(0, 90)}${end.line === start.line ? "" : " …"}  =>  ${replacement.replace(/\s+/g, " ").slice(0, 50)}` };
    });
  });
  return { tests, mutants };
}

const isRule = ({ file }) => file.includes(".property.test.");

function survivors(report) {
  const { mutants } = read(report);
  const files = new Map();
  for (const mutant of mutants) {
    const all = files.get(mutant.file) ?? files.set(mutant.file, { noticed: 0, left: [] }).get(mutant.file);
    if (["Killed", "Timeout"].includes(mutant.status)) all.noticed += 1;
    else if (["Survived", "NoCoverage"].includes(mutant.status)) all.left.push(mutant);
  }
  for (const [file, { noticed, left }] of [...files].sort((a, b) => b[1].left.length - a[1].left.length)) {
    if (!file.includes(text)) continue;
    console.log(`\n${file}: ${left.length} unnoticed, ${noticed} noticed`);
    if (text) for (const { status, text: what } of left) console.log(`  ${status === "NoCoverage" ? "never run " : ""}${what}`);
  }
}

/** Greedy, which is close enough to the smallest set: always the test that notices most of what is left. */
function cover(report) {
  const { tests, mutants } = read(report);
  const left = new Set(mutants.filter(({ status, killedBy }) => status === "Killed" && !killedBy.some((id) => isRule(tests.get(id)))));
  const by = new Map();
  for (const mutant of left) for (const id of mutant.killedBy) (by.get(id) ?? by.set(id, new Set()).get(id)).add(mutant);
  const keep = new Map();
  while (left.size > 0) {
    const [id, own] = [...by].map(([id, all]) => [id, [...all].filter((mutant) => left.has(mutant))]).sort((a, b) => b[1].length - a[1].length)[0];
    keep.set(id, own.length);
    for (const mutant of own) left.delete(mutant);
  }
  // A report of one part says nothing about the tests that never ran its lines.
  const about = new Set(mutants.flatMap(({ coveredBy }) => coveredBy));
  const files = new Map();
  for (const [id, test] of tests) if (about.has(id) && !isRule(test) && test.file.includes(text)) (files.get(test.file) ?? files.set(test.file, []).get(test.file)).push([keep.get(id) ?? 0, test.name]);
  const count = [...files.values()].flat();
  console.log(`${count.length} example tests, ${count.filter(([alone]) => alone > 0).length} needed`);
  for (const [file, own] of files) {
    console.log(`\n${file}`);
    for (const [alone, name] of own.sort((a, b) => a[0] - b[0])) console.log(`  ${alone === 0 ? "can go " : `needed for ${alone}`.padEnd(7)}  ${name}`);
  }
}

function only(report) {
  const { tests, mutants } = read(report);
  for (const [id, { file, name }] of tests) {
    if (!text || !`${file} ${name}`.includes(text)) continue;
    const alone = mutants.filter(({ status, killedBy }) => status === "Killed" && killedBy.length === 1 && killedBy[0] === id);
    console.log(`\n${file} > ${name}: ${alone.length}`);
    for (const mutant of alone) console.log(`  ${mutant.file}:${mutant.text}`);
  }
}

const commands = { lab, run: (folder) => run(folder, text), survivors, cover, only };
if (!commands[command] || !target) fail(HELP);
commands[command](target);
