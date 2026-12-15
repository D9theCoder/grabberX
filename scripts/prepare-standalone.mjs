// Copies the assets `next build` leaves out of apps/desktop/.next/standalone, so server.js can serve them itself.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const app = join(root, "apps", "desktop");
const standalone = join(app, ".next", "standalone");
// Next mirrors the workspace in its output: server.js and the app sit here, node_modules stays at the top.
const served = join(standalone, "apps", "desktop");

if (!existsSync(join(served, "server.js"))) {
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
if (existsSync(join(app, "public"))) {
  await cp(join(app, "public"), join(served, "public"), { recursive: true });
}

// The tracer follows `require`, so it takes sharp's .node file and leaves the libvips DLLs that file loads. Without
// them the packaged app has no thumbnails at all and the grid decodes every original.
if (process.platform === "win32") {
  const images = join(root, "node_modules", "@img");
  for (const name of (await readdir(images)).filter((entry) => entry.startsWith("sharp-"))) {
    const lib = join(images, name, "lib");
    if (!existsSync(lib)) continue;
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

console.log("Standalone output ready in apps/desktop/.next/standalone");
