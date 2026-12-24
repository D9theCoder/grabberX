/**
 * Run by .github/workflows/phone-screens.yml: lays the pictures of all its emulators together and puts them on a branch
 * of their own, where git alone can fetch them. The branch is one commit without a past, replaced each time, so the
 * pictures don't pile up in the repository.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { makeSheets, writeReadme } from "./lib/pictures.mjs";

const sharp = createRequire(new URL("../../desktop/package.json", import.meta.url))("sharp");
const { GITHUB_REF_NAME, GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN, ASKED = "" } = process.env;
const [from, folder] = process.argv.slice(2);
/** A log is there to say why something failed, and its end does. */
const LOG_BYTES = 400_000;
/** Older ones are of code that has long moved on. */
const KEEP_DAYS = 14;

function git(...args) {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd: folder, encoding: "utf8" });
  if (status !== 0) throw new Error(`git ${args[0]} failed: ${stderr.replaceAll(GH_TOKEN, "***")}`);
  return stdout.trim();
}

rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
const reports = [];
const errors = [];
for (const part of existsSync(from) ? readdirSync(from).sort() : []) {
  // The artifact of a look is called part-<look>.
  const look = part.replace(/^part-/, "");
  if (look !== "build" && !existsSync(join(from, part, "report.json"))) errors.push(`${look}: it stopped before the app was open, see the .txt files.`);
  for (const name of readdirSync(join(from, part))) {
    const file = join(from, part, name);
    if (name === "report.json") {
      const report = JSON.parse(readFileSync(file, "utf8"));
      reports.push(report);
      if (report.error) errors.push(`${look}: ${report.error}`);
    } else if (/\.(txt|log)$/.test(name)) writeFileSync(join(folder, `${look}-${name.replace(/\.log$/, ".txt")}`), readFileSync(file).subarray(-LOG_BYTES));
    // A quarter of the size, and no difference to the eye.
    else if (name.endsWith(".png")) await sharp(file).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toFile(join(folder, name.replace(/png$/, "jpg")));
    else if (!name.startsWith("sheet-") && name !== "README.md") cpSync(file, join(folder, name), { recursive: true });
  }
}
if (reports.length > 0) {
  const all = { asked: ASKED, results: reports.flatMap((report) => report.results), frames: reports.flatMap((report) => report.frames ?? []), ...(errors.length > 0 ? { error: errors.join(" ") } : {}) };
  writeFileSync(join(folder, "report.json"), JSON.stringify(all, null, 2));
}
await writeReadme(folder, { asked: ASKED, source: GITHUB_SHA, sheets: await makeSheets(folder) });

const url = `https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git`;
git("init", "-q", "-b", "pictures");
git("config", "user.name", "github-actions[bot]");
git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
git("add", "-A");
git("commit", "-q", "-m", `Pictures of ${GITHUB_SHA} [skip ci]`);
git("push", "-q", "--force", url, `HEAD:refs/heads/phone-pictures/${GITHUB_REF_NAME}`);
console.log(readFileSync(join(folder, "README.md"), "utf8"));

git("fetch", "-q", "--no-tags", "--filter=tree:0", url, "+refs/heads/phone-pictures/*:refs/old/*");
const oldest = Date.now() / 1000 - KEEP_DAYS * 86_400;
for (const line of git("for-each-ref", "--format=%(committerdate:unix) %(refname)", "refs/old/").split("\n").filter(Boolean)) {
  const [time, ref] = line.split(" ");
  if (Number(time) < oldest) git("push", "-q", url, `:${ref.replace("refs/old/", "refs/heads/phone-pictures/")}`);
}
