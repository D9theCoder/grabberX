// A grabberX PC that exists only for one test run: a made-up library in a temporary folder, the app's own dev server
// pointed at it, and a proxy in front of the phone gateway that notes every request the phone makes. A phone talks only
// HTTPS and trusts only the root in its pairing code (ADR-18), so the proxy has a certificate of that same root. Nothing here
// touches the repo's .gather, its media folders or an installed grabberX.
import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import https from "node:https";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { pcCertificates } from "../load-app.mjs";
import { sleep } from "./device.mjs";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../../", import.meta.url));
// sharp, Playwright and Next are the PC app's own packages.
const require = createRequire(join(repo, "apps", "desktop", "package.json"));

/** Newest month last. Enough months and files in "aurora" to scroll through for a while. */
export const ACCOUNTS = [
  { name: "aurora", hue: 205, months: [4, 5, 6, 7, 8, 9, 10, 11], perMonth: 18, videos: 2 },
  { name: "harbor", hue: 20, months: [6, 7, 8], perMonth: 12, videos: 0 },
  { name: "meadow", hue: 110, months: [10], perMonth: 9, videos: 0 },
  { name: "lumen", hue: 300, months: [5], perMonth: 8, videos: 0, site: "tiktok", stories: 5 },
  { name: "aleksandra_wisniewska_kowalczyk_photography", hue: 260, months: [9], perMonth: 14, videos: 0 },
  { name: "jo", hue: 40, months: [9], perMonth: 1, videos: 0 },
  { name: "Kyoto trip, spring 2026 (film scans, second roll)", hue: 340, months: [3, 4], perMonth: 6, videos: 0 },
  { name: "claude_instagram", hue: 180, months: [2, 8], perMonth: 5, videos: 0 },
  { name: "northwind.industries.archive", hue: 75, months: [1], perMonth: 4, videos: 0 },
  { name: "tessellate", hue: 230, months: [9, 10], perMonth: 7, videos: 1 },
  { name: "oakandash", hue: 95, months: [7], perMonth: 6, videos: 0 },
  { name: "nightferry", hue: 215, months: [8], perMonth: 3, videos: 0 },
  { name: "paperlantern_", hue: 10, months: [6], perMonth: 5, videos: 0 },
  { name: "saltmarsh", hue: 150, months: [5], perMonth: 9, videos: 0 },
];
const SHAPES = [
  [720, 2600],
  [3000, 700],
  [1440, 1800],
  [1440, 1440],
  [1920, 1280],
];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A TikTok photo post as gallery-dl names it: its id has the time in front. */
const tiktokName = (ms) => `${BigInt(Math.floor(ms / 1000)) << 32n}_01 Evening light [frame].jpg`;
const snowflake = (ms) => ((BigInt(ms) - 1288834974657n) << 22n).toString();

function hex(hue, saturation, lightness) {
  const channel = (n) => {
    const k = (n + hue / 30) % 12;
    const value = lightness - saturation * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** Sharp edges, thin lines and big type, so a soft thumbnail or a missing one shows at a glance. */
function artwork(width, height, hue, title, number) {
  const lines = [];
  for (let x = 80; x < width; x += 80) lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}"/>`);
  for (let y = 80; y < height; y += 80) lines.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}"/>`);
  const cx = width * (0.25 + ((number * 37) % 50) / 100);
  const cy = height * (0.25 + ((number * 53) % 35) / 100);
  const rings = [0.34, 0.26, 0.18, 0.1]
    .map((r, i) => `<circle cx="${cx}" cy="${cy}" r="${width * r}" fill="${hex((hue + i * 45 + number * 11) % 360, 0.85, 0.35 + i * 0.14)}"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${hex(hue, 0.7, 0.7)}"/><stop offset="1" stop-color="${hex((hue + 70) % 360, 0.75, 0.2)}"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <g stroke="#ffffff" stroke-opacity="0.3" stroke-width="2">${lines.join("")}</g>
    ${rings}
    <g font-family="Arial" font-weight="bold" fill="#ffffff" stroke="#000000" stroke-width="4" text-anchor="middle">
      <text x="${width / 2}" y="${height * 0.74}" font-size="${width * 0.14}">${title}</text>
      <text x="${width / 2}" y="${height * 0.92}" font-size="${width * 0.17}">#${number}</text>
    </g>
  </svg>`;
}

export async function makeLibrary(media, ffmpeg) {
  const key = createHash("sha256")
    .update(JSON.stringify({ v: 2, ACCOUNTS, SHAPES, hasFfmpeg: Boolean(ffmpeg) }))
    .digest("hex")
    .slice(0, 12);
  const cacheDir = join(tmpdir(), `grabberx-mobile-e2e-fixtures-${key}`);
  const readyFile = join(cacheDir, ".ready");
  if (existsSync(readyFile)) {
    const count = Number((await readFile(readyFile, "utf8")).trim());
    if (count > 0) {
      await cp(cacheDir, media, { recursive: true, preserveTimestamps: true });
      await rm(join(media, ".ready"), { force: true });
      return count;
    }
  }

  const sharp = require("sharp");
  const jobs = [];
  for (const account of ACCOUNTS) {
    const images = join(media, account.name, "Image");
    await mkdir(images, { recursive: true });
    // A folder counts as an account once gallery-dl's ledger is in it.
    const ledger = new DatabaseSync(join(media, account.name, "archive.sqlite3"));
    ledger.exec("CREATE TABLE archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
    ledger.close();
    let number = 0;
    for (const month of account.months) {
      for (let i = 0; i < account.perMonth; i++) {
        const n = ++number;
        const date = new Date(Date.UTC(2026, month - 1, 1 + Math.floor((i * 27) / account.perMonth), 12, i));
        const file = join(images, account.site === "tiktok" ? tiktokName(date.getTime()) : `${snowflake(date.getTime())}_1.jpg`);
        const [width, height] = SHAPES[n % SHAPES.length];
        jobs.push(async () => {
          const svg = artwork(width, height, (account.hue + month * 29) % 360, `${MONTH_NAMES[month - 1]} 2026`, n);
          await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toFile(file);
          await utimes(file, date, date);
        });
      }
    }
    if (account.stories) {
      const stories = join(media, account.name, "Stories");
      await mkdir(stories, { recursive: true });
      for (let i = 0; i < account.stories; i++) {
        const date = new Date(Date.UTC(2026, account.months.at(-1) - 1, 20 + i, 19));
        const file = join(stories, tiktokName(date.getTime()));
        jobs.push(async () => {
          await sharp(Buffer.from(artwork(1080, 1920, (account.hue + 180 + i * 20) % 360, "Story", i + 1))).jpeg({ quality: 90 }).toFile(file);
          await utimes(file, date, date);
        });
      }
    }
    if (account.videos && ffmpeg) {
      const videos = join(media, account.name, "Video");
      await mkdir(videos, { recursive: true });
      for (let i = 0; i < account.videos; i++) {
        const date = new Date(Date.UTC(2026, account.months.at(-1) - 1, 3 + i * 9, 18));
        const file = join(videos, `${snowflake(date.getTime())}_1.mp4`);
        jobs.push(() =>
          run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=4", "-pix_fmt", "yuv420p", file]),
        );
      }
    }
  }
  const next = jobs[Symbol.iterator]();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (const job of next) await job();
    }),
  );
  // Populate the cross-run fixture cache atomically (best effort).
  const staging = `${cacheDir}.tmp-${process.pid}`;
  try {
    await rm(staging, { recursive: true, force: true });
    await cp(media, staging, { recursive: true, preserveTimestamps: true });
    await writeFile(join(staging, ".ready"), String(jobs.length));
    await rename(staging, cacheDir);
  } catch {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
  return jobs.length;
}

/** Sharing on, and three finished runs for History. */
export async function seedState(home, media, noGalleryDl, favorites) {
  const runs = join(home, "runs");
  await mkdir(runs, { recursive: true });
  const write = (file, value) => writeFile(file, JSON.stringify(value, null, 2));
  await write(join(home, "settings.json"), { mediaRoot: media, galleryDlPath: noGalleryDl });
  await write(join(home, "mobile.json"), { enabled: true, autoOffAt: null });
  if (favorites) {
    const accounts = {};
    for (const { name } of ACCOUNTS) {
      const photos = (await readdir(join(media, name, "Image"))).filter((_, i) => i % 5 === 0);
      const videos = await readdir(join(media, name, "Video")).catch(() => []);
      accounts[name] = { favorites: [...photos, ...videos].map((file) => file.split("_")[0]), resume: {} };
    }
    await write(join(home, "gallery.json"), { baseline: Date.now(), accounts, albums: [] });
  }

  // Resolved by load-app.mjs, which the suite imports first.
  const { createDefaultSpec } = await import("@grabberx/shared/lib/spec");
  const base = createDefaultSpec({ defaultMedia: "all", cookies: { browser: "firefox" } });
  const record = (day, account, status, counts, extra = {}, spec = {}) => ({
    id: `2026-12-${day}T09-14-02_${account}`,
    spec: { ...base, account, ...spec },
    steps: [{ label: "images", argv: ["--version"] }],
    status,
    stepIndex: 0,
    counts,
    startedAt: `2026-12-${day}T09:14:02.000Z`,
    endedAt: `2026-12-${day}T09:16:40.000Z`,
    ...extra,
  });
  for (const item of [
    record("10", "aurora", "done", { saved: 146, skipped: 12, failed: 0 }, { exitCode: 0 }),
    record("09", "harbor", "failed", { saved: 4, skipped: 0, failed: 2 }, { exitCode: 1, errorKind: "rateLimit" }),
    record("08", "lumen", "done", { saved: 13, skipped: 0, failed: 0 }, { exitCode: 0 }, { site: "tiktok", content: ["stories", "posts"] }),
  ]) {
    await write(join(runs, `${item.id}.json`), item);
    const lines = Array.from({ length: 40 }, (_, i) => `${media}\\${item.spec.account}\\Image\\file_${i + 1}.jpg`);
    await writeFile(join(runs, `${item.id}.log`), `${lines.join("\n")}\n`);
  }
}

export async function freePorts(count) {
  const servers = await Promise.all(
    Array.from({ length: count }, () => new Promise((resolve) => {
      const server = createServer();
      server.listen(0, "127.0.0.1", () => resolve(server));
    })),
  );
  const ports = servers.map((server) => server.address().port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

export class ThrowawayPc {
  /** Every request the phone has made, oldest first. */
  requests = [];

  /** One more post in "aurora", which nobody has seen yet. */
  async addPost() {
    const images = join(this.media, "aurora", "Image");
    const photo = (await readdir(images)).sort()[0];
    await cp(join(images, photo), join(images, `${snowflake(Date.UTC(2026, 10, 29))}_1.jpg`));
  }

  /** Adds this many accounts of one photo each, enough to scroll the Library. The tests that name every account come before it. */
  async addAccounts(count) {
    const from = join(this.media, "harbor");
    const photo = (await readdir(join(from, "Image")))[0];
    await Promise.all(
      Array.from({ length: count }, async (_, i) => {
        const to = join(this.media, `crowd_${String(i + 1).padStart(3, "0")}`);
        await cp(join(from, "Image", photo), join(to, "Image", photo));
        await cp(join(from, "archive.sqlite3"), join(to, "archive.sqlite3"));
      }),
    );
  }

  /** `favorites`: every fifth photo and every video is one already. */
  constructor(artifacts, log, { favorites = false } = {}) {
    this.artifacts = artifacts;
    this.log = log;
    this.favorites = favorites;
  }

  async start() {
    this.root = await mkdtemp(join(tmpdir(), "grabberx-mobile-e2e-"));
    this.home = join(this.root, "home");
    const media = join(this.root, "media");
    this.media = media;
    const bundled = join(repo, "build", "ffmpeg", "ffmpeg.exe");
    const ffmpeg = existsSync(bundled) ? bundled : "ffmpeg";
    const hasFfmpeg = await run(ffmpeg, ["-version"]).then(() => true, () => false);
    this.log(`Making a throwaway library in ${this.root}`);
    const files = await makeLibrary(media, hasFfmpeg ? ffmpeg : null);
    const noGalleryDl = join(this.root, "no-gallery-dl.exe");
    await seedState(this.home, media, noGalleryDl, this.favorites);

    const [port, gatewayPort, proxyPort] = await freePorts(3);
    Object.assign(this, { port, gatewayPort, proxyPort });
    this.log(`Starting grabberX on 127.0.0.1:${port} with ${files} files (a dev server: its first pages take a while)`);
    const env = {
      ...process.env,
      GATHER_HOME: this.home,
      GATHER_MEDIA_ROOT: media,
      GATHER_PORT: String(port),
      GATHER_MOBILE_PORT: String(gatewayPort),
      GATHER_GALLERY_DL: noGalleryDl,
      ...(hasFfmpeg ? { GATHER_FFMPEG: ffmpeg } : {}),
      NEXT_TELEMETRY_DISABLED: "1",
    };
    delete env.GATHER_PACKAGED;
    delete env.NODE_ENV;
    this.server = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "dev", "-H", "127.0.0.1", "-p", String(port), join("apps", "desktop")], {
      cwd: repo,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output = createWriteStream(join(this.artifacts, "pc-server.log"));
    this.server.stdout.pipe(output, { end: false });
    this.server.stderr.pipe(output, { end: false });

    await this.answering(`http://127.0.0.1:${port}/settings`, 240_000);
    await this.answering(`http://127.0.0.1:${gatewayPort}/m/pair`, 60_000);
    await this.startProxy();
  }

  /** The root the PC made when phone access was turned on. */
  async #root() {
    const { keyPem, certPem } = JSON.parse(await readFile(join(this.home, "mobile-ca.json"), "utf8"));
    return { keyPem, certPem };
  }

  async answering(url, timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      if (this.server.exitCode !== null) {
        throw new Error(`The PC server stopped. Is "npm run dev" running in this folder? See ${join(this.artifacts, "pc-server.log")}`);
      }
      const ok = await fetch(url, { signal: AbortSignal.timeout(60_000) }).then((response) => response.ok, () => false);
      if (ok) return;
      if (Date.now() > end) throw new Error(`Nothing answered at ${url}.`);
      await sleep(500);
    }
  }

  async startProxy() {
    const root = await this.#root();
    const own = (await pcCertificates()).generateLeafCert(root, []);
    // With the root behind it, as the PC sends it: the phone holds that one against its pin.
    this.proxy = https.createServer({ key: own.keyPem, cert: own.certPem + root.certPem }, (request, response) => {
      // A PC that is off doesn't answer.
      if (this.unplugged) return void request.socket.destroy();
      const entry = { method: request.method, url: request.url, status: 0, at: Date.now() };
      this.requests.push(entry);
      const upstream = https.request(
        { host: "127.0.0.1", port: this.gatewayPort, ca: root.certPem, method: request.method, path: request.url, headers: request.headers },
        (answer) => {
          entry.status = answer.statusCode;
          response.writeHead(answer.statusCode, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on("error", () => response.destroy());
      response.on("close", () => upstream.destroy());
      request.pipe(upstream);
    });
    await new Promise((resolve) => this.proxy.listen(this.proxyPort, "127.0.0.1", resolve));
  }

  /** Takes the PC away from the phone, or brings it back, as leaving home does. */
  plug(on) {
    this.unplugged = !on;
    if (!on) this.proxy.closeAllConnections();
  }

  /** Runs `use` on the desktop's own Settings → Phones. */
  async #onPhonesPage(use) {
    const { chromium } = require("@playwright/test");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(120_000);
      await page.goto(`http://127.0.0.1:${this.port}/settings?tab=phones`);
      // A click before the page has come alive does nothing.
      await page.waitForLoadState("networkidle");
      return await use(page);
    } finally {
      await browser.close();
    }
  }

  /** A pairing link from there, pointed at the proxy. Its last part is the pin of the root. */
  pairingLink() {
    return this.#onPhonesPage(async (page) => {
      await page.getByRole("button", { name: "Pair a phone" }).click();
      await page.getByRole("button", { name: "Show code" }).click();
      const link = new URL((await page.getByTestId("pairing-link").textContent()).trim());
      return `https://127.0.0.1:${this.proxyPort}${link.pathname}${link.hash}`;
    });
  }

  /** Turns "Can start downloads" on or off for the paired phone. */
  allowDownloads(on) {
    return this.#allow("Can start downloads", on);
  }

  /** The same for "Can delete and rename", which Set account needs too. */
  allowManaging(on) {
    return this.#allow("Can delete and rename", on);
  }

  #allow(label, on) {
    return this.#onPhonesPage(async (page) => {
      await page.getByRole("button", { name: /Last seen/ }).first().click();
      const allowed = page.getByRole("switch", { name: new RegExp(label) });
      await allowed.waitFor();
      if ((await allowed.getAttribute("aria-checked")) !== String(on)) await allowed.click();
      // The answer comes back once the PC has written it down.
      for (let i = 0; i < 100 && (await allowed.getAttribute("aria-checked")) !== String(on); i++) await sleep(200);
      if ((await allowed.getAttribute("aria-checked")) !== String(on)) throw new Error(`"${label}" didn't turn ${on ? "on" : "off"}.`);
    });
  }

  /** Waits for the PC to finish making thumbnails, so they don't compete with what is measured. */
  async quiet(timeout = 240_000) {
    const count = async () => (await readdir(this.home, { recursive: true }).catch(() => [])).length;
    const end = Date.now() + timeout;
    let before = await count();
    let still = 0;
    while (still < 3 && Date.now() < end) {
      await sleep(3000);
      const now = await count();
      still = now === before ? still + 1 : 0;
      before = now;
    }
  }

  async stop() {
    if (this.proxy) {
      this.proxy.closeAllConnections();
      await new Promise((resolve) => this.proxy.close(resolve));
      await writeFile(
        join(this.artifacts, "requests.log"),
        this.requests.map((r) => `${new Date(r.at).toISOString()} ${r.status} ${r.method} ${r.url}`).join("\n"),
      );
    }
    if (this.server && this.server.exitCode === null) {
      const gone = new Promise((resolve) => this.server.once("exit", resolve));
      // Next starts workers of its own, which outlive a plain kill on Windows.
      if (process.platform === "win32") await run("taskkill", ["/pid", String(this.server.pid), "/T", "/F"]).catch(() => {});
      else this.server.kill("SIGTERM");
      await gone;
    }
    if (this.root) await rm(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}
