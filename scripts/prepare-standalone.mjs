// Copies the assets `next build` leaves out of apps/desktop/.next/standalone, so server.js can serve them itself.
import { execFileSync, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const root = process.cwd();
const app = join(root, "apps", "desktop");
const standalone = join(app, ".next", "standalone");
// Next mirrors the workspace in its output: server.js and the app sit here, node_modules stays at the top.
const served = join(standalone, "apps", "desktop");

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

if (!(await exists(join(served, "server.js")))) {
  console.error(`No ${join(served, "server.js")}. Run \`npm run build\` first.`);
  process.exit(1);
}

// The tracer can pull these in (instrumentation.ts, or a build that ran the queue in the project folder).
// .gather holds run history and must never reach an installer; the rest is source the server does not read.
for (const folder of [".gather", "src", "packages", "docs", "e2e", "scripts", "electron", "build", "release", "apps/mobile", "playwright.config.ts"]) {
  for (const base of [standalone, served]) await rm(join(base, folder), { recursive: true, force: true });
}

await mkdir(join(served, ".next"), { recursive: true });
await cp(join(app, ".next", "static"), join(served, ".next", "static"), { recursive: true });
if (await exists(join(app, "public"))) {
  await cp(join(app, "public"), join(served, "public"), { recursive: true });
}

// The tracer follows `require`, so it takes sharp's .node file and leaves the libvips DLLs that file loads. Without
// them the packaged app has no thumbnails at all and the grid decodes every original.
if (process.platform === "win32") {
  const images = join(root, "node_modules", "@img");
  for (const name of (await readdir(images)).filter((entry) => entry.startsWith("sharp-"))) {
    const lib = join(images, name, "lib");
    if (!(await exists(lib))) continue;
    const target = join(standalone, "node_modules", "@img", name, "lib");
    await mkdir(target, { recursive: true });
    for (const file of (await readdir(lib)).filter((entry) => entry.endsWith(".dll"))) {
      await cp(join(lib, file), join(target, file));
    }
  }
}
// A relative path, so a missing copy cannot be satisfied by the project's own node_modules above this folder.
execFileSync(process.execPath, ["-e", "require('./node_modules/sharp')"], { cwd: standalone, stdio: "inherit" });

await cp(join(root, "scripts", "server-boot.cjs"), join(standalone, "boot.cjs"));
const bootFiles = await recordBootFiles();
await writeFile(join(standalone, "boot-files.json"), JSON.stringify(bootFiles));

console.log(`Standalone output ready in apps/desktop/.next/standalone (${bootFiles.length} files read ahead at start)`);

/** Starts the server once against an empty throwaway library and lists what it read to show its first pages. */
async function recordBootFiles() {
  const scratch = await mkdtemp(join(tmpdir(), "grabberx-boot-"));
  const media = join(scratch, "media");
  const account = join(media, "sample", "Image");
  await mkdir(account, { recursive: true });
  await mkdir(join(scratch, "home"), { recursive: true });
  await writeFile(join(media, "sample", "archive.sqlite3"), "");
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await writeFile(join(account, "1_1.png"), Buffer.from(pixel, "base64"));
  await writeFile(join(scratch, "home", "settings.json"), JSON.stringify({ mediaRoot: media }));

  const port = await new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const server = spawn(process.execPath, ["--require", join(root, "scripts", "boot-recorder.cjs"), join("apps", "desktop", "server.js")], {
    cwd: standalone,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      GATHER_PORT: String(port),
      GATHER_HOME: join(scratch, "home"),
      GATHER_MEDIA_ROOT: media,
      GATHER_NO_WARM: "1",
    },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  try {
    const get = (url) => fetch(`http://127.0.0.1:${port}${url}`).then((response) => response.arrayBuffer());
    const deadline = Date.now() + 60_000;
    while (!(await get("/api/health").then(() => true, () => false))) {
      if (Date.now() > deadline || server.exitCode !== null) throw new Error("The built server did not start.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const thumb = "/api/media?account=sample&path=Image%2F1_1.png&thumb=480";
    for (const url of ["/", "/library", "/library/sample", "/history", "/settings", thumb]) await get(url);
    const read = await new Promise((resolve, reject) => {
      server.once("message", resolve);
      server.once("exit", () => reject(new Error("The built server stopped while its files were being listed.")));
      server.send("list");
    });

    // What the first window asks for, and the libraries sharp loads without Node seeing a read.
    const listed = new Set(read);
    for (const folder of ["apps/desktop/.next/static", "node_modules/@img"]) {
      for (const entry of await readdir(join(standalone, folder), { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) listed.add(relative(standalone, join(entry.parentPath, entry.name)));
      }
    }
    return [...listed];
  } finally {
    server.kill();
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
