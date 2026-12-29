// Starts the packaged app against throwaway folders and asks it for what a release has broken before: its server,
// its pages and a thumbnail (which needs sharp's native libraries to have been packaged).
//   node scripts/smoke-packaged.mjs [release/win-unpacked]
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const folder = resolve(process.argv[2] ?? "release/win-unpacked");
const exe = join(folder, "grabberX.exe");
if (!existsSync(exe)) throw new Error(`No packaged app at ${exe}. Run "npm run pack" first.`);
// The app goes on without it and only says that a page has no media, so nothing else would notice.
for (const reader of ["grabberx_page.py", "grabberx_tiktok.py"]) {
  if (!existsSync(join(folder, "resources", "extractors", reader))) throw new Error(`${reader} was not packaged.`);
}

const scratch = await mkdtemp(join(tmpdir(), "grabberx-smoke-"));
const home = join(scratch, "home");
const media = join(scratch, "media");
await mkdir(join(media, "sample", "Image"), { recursive: true });
await mkdir(home, { recursive: true });
await writeFile(join(media, "sample", "archive.sqlite3"), "");
await writeFile(join(media, "sample", "Image", "1800000000000000001_1.png"), picture(1200, 900));
await writeFile(join(home, "settings.json"), JSON.stringify({ mediaRoot: media }));

const key = randomBytes(32).toString("base64url");
const app = spawn(exe, [], {
  env: { ...process.env, GATHER_HOME: home, GATHER_MEDIA_ROOT: media, GATHER_NO_UPDATE: "1", GATHER_SMOKE: "1", GATHER_LOCAL_KEY: key },
  stdio: "ignore",
});

let failed = false;
try {
  const port = await readyPort();
  const get = async (path) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-gather-local": key } });
    if (!response.ok) throw new Error(`${path} answered ${response.status}.`);
    return response;
  };
  await get("/api/health");
  const stranger = await fetch(`http://127.0.0.1:${port}/library`);
  if (stranger.status !== 403) throw new Error(`Without the window's key /library answered ${stranger.status}, not 403.`);
  for (const page of ["/", "/library", "/library/sample", "/history", "/settings"]) {
    const html = await (await get(page)).text();
    if (html.includes('id="__next_error__"')) throw new Error(`${page} rendered the error page.`);
  }
  const thumb = await get("/api/media?account=sample&path=Image%2F1800000000000000001_1.png&thumb=480");
  const type = thumb.headers.get("content-type");
  if (type !== "image/webp") throw new Error(`The thumbnail came back as ${type}: sharp did not load.`);
  // Its worker, its libraries and its model all have to be plain files that the packaged server finds.
  const similar = await (await get("/api/similar?account=sample&path=Image%2F1800000000000000001_1.png")).json();
  if (similar.problem || !Array.isArray(similar.files)) throw new Error(`"More like this" can't compare pictures: ${JSON.stringify(similar)}`);
  console.log("Packaged app: server, pages, thumbnail and picture model all answered.");
} catch (error) {
  failed = true;
  console.error(String(error));
  console.error(await readFile(join(home, "logs", "gather.log"), "utf8").catch(() => "(no log)"));
} finally {
  if (app.pid !== undefined) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}
process.exit(failed ? 1 : 0);

async function readyPort() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const log = await readFile(join(home, "logs", "gather.log"), "utf8").catch(() => "");
    const port = [...log.matchAll(/starting the server on port (\d+)/g)].at(-1)?.[1];
    if (port && log.includes("server ready in")) return Number(port);
    if (app.exitCode !== null) throw new Error(`The app quit with code ${app.exitCode} before its server was ready.`);
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error("The app's server was not ready within 90 s.");
}

function picture(width, height) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3), 90);
  for (let y = 0; y < height; y++) rows[y * (1 + width * 3)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
