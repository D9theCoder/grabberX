/**
 * The pictures of screens.mjs, taken by an emulator on GitHub: `npm run screens:github -w apps/mobile -- glass dark album`.
 * It needs only git: a push asks for them (.github/workflows/phone-screens.yml), and they come back on a branch.
 * `screens:get` waits again for the ones last asked for. See docs/OFFSCREEN-SHADER-RENDERING.md.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAsk } from "./lib/ask.mjs";

/** Always the same branch, because GitHub keeps what a build can reuse for each branch apart. */
const BRANCH = "phone-screens-pc";
const PICTURES = "phone-pictures";
const FOLDER = fileURLToPath(new URL(".artifacts/github/", import.meta.url));
const LONGEST_MINUTES = 110;

function git(args, options = {}) {
  const { status, stdout, stderr, error } = spawnSync("git", args, { cwd: import.meta.dirname, encoding: "utf8", ...options });
  if (error) throw error;
  if (status !== 0) throw Object.assign(new Error(`git ${args[0]} failed: ${stderr.trim()}`), { stderr });
  return stdout.trim();
}

/** The commit a branch of the remote is at, or "". */
const remote = (branch) => git(["ls-remote", "origin", `refs/heads/${branch}`]).split(/\s/)[0];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const saved = join(git(["rev-parse", "--absolute-git-dir"]), "phone-screens.json");

/** Pushes the code as it is now, with the ask in the commit's message, and leaves this folder and its branch as they are. */
function request(asked) {
  const message = `test: take pictures of the phone app [screens${asked ? `: ${asked}` : ""}]`;
  // A commit of what is changed but not committed, or nothing when there is none.
  const changed = git(["stash", "create"]);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "--full-name", "--", git(["rev-parse", "--show-toplevel"])]);
  if (untracked) console.log(`New files git doesn't know yet are NOT in it (git add them first):\n${untracked}`);
  const commit = git(["commit-tree", `${changed || "HEAD"}^{tree}`, "-p", "HEAD", "-m", message]);
  try {
    git(["push", "--force", "origin", `${commit}:refs/heads/${BRANCH}`]);
    if (changed) console.log("Your uncommitted changes are in it, so they are on GitHub too now, on a side branch.");
    return { commit, branch: BRANCH };
  } catch (error) {
    // A cloud session may be allowed to push to its own branch only.
    const own = git(["branch", "--show-current"]);
    if (!own || own === "main") throw error;
    console.log(`Can't push to ${BRANCH} (${error.stderr?.trim().split("\n").at(-1) ?? error.message}).\nAsking on ${own} instead, with an empty commit. Its first run builds the whole app.`);
    if (changed) console.log("Only what is committed is in it.");
    const empty = git(["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", message]);
    git(["push", "origin", `${empty}:refs/heads/${own}`]);
    git(["merge", "--ff-only", "--quiet", empty]);
    return { commit: empty, branch: own };
  }
}

async function collect({ commit, branch }) {
  const from = `${PICTURES}/${branch}`;
  const page = `${git(["remote", "get-url", "origin"]).replace(/\.git$/, "").replace(/^.*github\.com[:/]/, "https://github.com/")}/actions/workflows/phone-screens.yml`;
  console.log(`Waiting for ${from}. The run: ${page}`);
  const end = Date.now() + LONGEST_MINUTES * 60_000;
  let looked = "";
  while (Date.now() < end) {
    // The network may be away for a moment.
    const [now, asked] = [from, branch].map((name) => {
      try {
        return remote(name);
      } catch {
        return null;
      }
    });
    if (now && now !== looked) {
      looked = now;
      git(["fetch", "--no-tags", "origin", now]);
      if (git(["log", "-1", "--format=%s", now]).includes(commit)) return unpack(now);
    }
    if (asked && asked !== commit) throw new Error(`${branch} has been pushed again since, and GitHub works only for the newest push. Ask again.`);
    await sleep(15_000);
  }
  throw new Error(`Nothing came in ${LONGEST_MINUTES} minutes. Look at the run: ${page}`);
}

/** Puts the pictures in e2e/.artifacts/github, and says what is there. */
function unpack(commit) {
  rmSync(FOLDER, { recursive: true, force: true });
  mkdirSync(FOLDER, { recursive: true });
  const index = `${saved}.index`;
  git([`--work-tree=${FOLDER}`, "checkout", commit, "--", "."], { cwd: FOLDER, env: { ...process.env, GIT_INDEX_FILE: index } });
  rmSync(index, { force: true });
  const readme = readFileSync(join(FOLDER, "README.md"), "utf8");
  console.log(`\n${readme.split("\n## Pictures")[0].trim()}\n\nPictures: ${FOLDER}`);
  return /^- Result: all /m.test(readme) ? 0 : 1;
}

const args = process.argv.slice(2);
try {
  let asked;
  if (args[0] === "--get") {
    asked = JSON.parse(readFileSync(saved, "utf8"));
  } else {
    readAsk(args.join(" "));
    asked = request(args.join(" "));
    writeFileSync(saved, JSON.stringify(asked));
  }
  process.exitCode = await collect(asked);
} catch (error) {
  console.error(error.code === "ENOENT" ? "Nothing was asked for from this folder yet." : error.message);
  process.exitCode = 2;
}
