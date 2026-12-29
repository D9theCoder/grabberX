import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OWN_PART_BYTES } from "@grabberx/shared/lib/own-files";
import { PHONE_KNOWS, PHONE_KNOWS_HEADER } from "@grabberx/shared/lib/mobile-actions";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import { writeArchiveFile } from "@/server/archive";
import { closeCaptions } from "@/server/caption-index";
import { createDriveKey } from "@/server/drive/keys";
import { saveDriveRootFolderId, saveDriveSettings } from "@/server/drive/settings";
import { peekAccountMarks } from "@/server/gallery-state";
import { listDevices, revokeAllDevices, setDevicePermission } from "@/server/mobile/devices";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { createPairingToken, resetPairingState } from "@/server/mobile/pairing";
import { jobSpec, listen, put, putArchive, fileSandbox } from "@/test/kit";
import { pcItem, pcStorageSchema } from "@grabberx/shared/lib/storage";
import type { PcStorage } from "@grabberx/shared/lib/storage";

const runner = vi.hoisted(() => ({ mode: "lines" as "lines" | "tree", calls: [] as string[][] }));
const fixture = fileURLToPath(new URL("../__fixtures__/fake-gallery-dl.mjs", import.meta.url));

// A test must never fill the real Recycle Bin: "recycling" here deletes the file and records the path.
const recycled = vi.hoisted(() => [] as string[]);
const binned = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("@/server/recycle", async () => {
  const { readFile, rename, unlink, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { basename, join } = await import("node:path");
  const folderBin = (path: string) => join(tmpdir(), `gather-hooks-bin-${process.pid}-${basename(path)}`);
  return {
    sendFolderToRecycleBin: async (path: string) => {
      await rename(path, folderBin(path));
      return { ok: true };
    },
    restoreFolderFromRecycleBin: async (path: string) => rename(folderBin(path), path).then(() => true, () => false),
    sendToRecycleBin: async (paths: readonly string[]) =>
      Promise.all(
        paths.map(async (path) => {
          recycled.push(path);
          try {
            binned.set(path, await readFile(path));
            await unlink(path);
            return true;
          } catch {
            return false;
          }
        }),
      ),
    restoreFromRecycleBin: async (paths: readonly string[]) =>
      Promise.all(
        paths.map(async (path) => {
          const data = binned.get(path);
          if (!data) return false;
          binned.delete(path);
          await writeFile(path, data);
          return true;
        }),
      ),
  };
});

vi.mock("@/server/runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/runner")>();
  return {
    ...actual,
    startProcess: (options: Parameters<typeof actual.startProcess>[0]) => {
      if (options.exe !== "fake-gallery-dl.exe") return actual.startProcess(options);
      runner.calls.push(options.argv);
      return actual.startProcess({ ...options, exe: process.execPath, argv: [fixture, `--mode=${runner.mode}`] });
    },
  };
});

const box = fileSandbox();
afterAll(closeCaptions);
let upstream: Awaited<ReturnType<typeof listen>>;
let gateway: GatewayHandle;
let upstreamHits = 0;
let hooksModule: typeof import("@/server/mobile/hooks");
let queueModule: typeof import("@/server/run-queue");
let store: typeof import("@/server/store");

beforeAll(async () => {
  process.env.GATHER_GALLERY_DL = "fake-gallery-dl.exe";
  // RunQueue executes markInterrupted on import, so GATHER_HOME must point into the sandbox first.
  [hooksModule, queueModule, store] = await Promise.all([
    import("@/server/mobile/hooks"),
    import("@/server/run-queue"),
    import("@/server/store"),
  ]);
  await queueModule.runQueue.whenReady();
});

let homes = 0;

beforeEach(async () => {
  runner.mode = "lines";
  runner.calls = [];
  process.env.GATHER_HOME = join(box.root, `home-${++homes}`);
  await mkdir(process.env.GATHER_HOME);
  upstreamHits = 0;
  upstream = await listen((_req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<p>gallery</p>");
  });
  gateway = await startGateway({ port: 0, host: "127.0.0.1", upstreamPort: upstream.port, ...hooksModule.createMobileHooks() });
});

afterEach(async () => {
  await queueModule.runQueue.stopAll();
  resetPairingState();
  await revokeAllDevices();
  await gateway.close();
  await upstream.close();
});

const url = (path: string) => `http://127.0.0.1:${gateway.port}${path}`;
/** As Tailscale Serve on this PC marks what reached it over HTTPS: a phone talks to the gateway over TLS only. */
const TLS = { "x-forwarded-proto": "https" };
const JSON_HEADERS = { ...TLS, "content-type": "application/json", "user-agent": "Mozilla/5.0 (Linux; Android 15) Chrome/130.0.0.0 Mobile" };
const get = (path: string, cookie = "", headers: Record<string, string> = {}) => fetch(url(path), { headers: { ...TLS, cookie, ...headers } });
const getJson = async <T = Record<string, unknown>>(path: string, cookie: string) => (await (await get(path, cookie)).json()) as T;
/** A string body goes as it is, anything else as JSON. */
const send = (path: string, body: unknown, cookie = "", headers: Record<string, string> = {}) =>
  fetch(url(path), {
    method: "POST",
    headers: { ...JSON_HEADERS, cookie, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const pair = (token: unknown, headers: Record<string, string> = {}, driveKey?: string) => send("/m/api/pair", { token, driveKey }, "", headers);
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;
const download = (cookie: string, body: unknown, headers: Record<string, string> = {}) => send("/m/api/downloads", body, cookie, headers);
const act = (cookie: string, body: unknown, headers: Record<string, string> = {}) => send("/m/api/act", body, cookie, headers);
const grant = (permission: Parameters<typeof setDevicePermission>[1]) => setDevicePermission(listDevices()[0]!.id, permission, true);
const stepCalls = () => runner.calls.filter((argv) => !argv.includes("-j"));
const finished = async (res: Response) => queueModule.runQueue.waitFor(((await res.json()) as { runId: string }).runId);
/** A run the desktop started, as opposed to a phone. */
const desktopRun = (account: string) =>
  queueModule.runQueue.enqueue(jobSpec({ account, media: "images" }, DEFAULT_ADVANCED));
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const account = { mode: "account", account: "alice", kind: "both" };

async function pairPhone(canDownload = false, driveKey?: string): Promise<string> {
  const res = await pair(createPairingToken().token, {}, driveKey);
  expect(res.status).toBe(200);
  if (canDownload) expect(await setDevicePermission(listDevices()[0]!.id, "canDownload", true)).toBe(true);
  return cookieOf(res);
}

describe("isSameSiteJsonPost", () => {
  const json = { "content-type": "application/json" };
  const host = "192.168.1.5:3211";

  it.each<[string, Record<string, string>, boolean]>([
    ["plain text", { "content-type": "text/plain" }, false],
    ["a form", { "content-type": "application/x-www-form-urlencoded" }, false],
    ["no content type", {}, false],
    ["JSON", json, true],
    ["a matching Origin", { ...json, origin: `http://${host}`, host }, true],
    ["another Origin", { ...json, origin: "http://evil.example", host }, false],
    ["a null Origin", { ...json, origin: "null", host }, false],
  ])("answers %s", (_name, headers, expected) => {
    expect(hooksModule.isSameSiteJsonPost(headers)).toBe(expected);
  });
});

describe("pairing over HTTP", () => {
  it("trades a fresh code, once, for an HttpOnly, SameSite=Lax session that opens the gallery", async () => {
    const { token } = createPairingToken();
    const res = await pair(token);
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^gather_m=[A-Za-z0-9_-]{40,}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+; Secure$/);

    const again = await pair(token);
    expect(again.status).toBe(401);
    expect(again.headers.get("set-cookie")).toBeNull();
    expect(listDevices()).toHaveLength(1);
    const wrong = await pair("a".repeat(26));
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error).toMatch(/didn't work/);

    const page = await get("/api/media?account=a&path=b.jpg", cookieOf(res));
    expect([page.status, await page.text()]).toEqual([200, "<p>gallery</p>"]);
  });

  it("refuses a form post, a cross-origin post, bad JSON and an oversized body, keeping the code", async () => {
    const { token } = createPairingToken();
    const form = await send("/m/api/pair", `token=${token}`, "", { "content-type": "application/x-www-form-urlencoded" });
    expect(form.status).toBe(400);
    expect((await pair(token, { origin: "http://evil.example" })).status).toBe(400);
    expect((await send("/m/api/pair", "{nope")).status).toBe(400);
    const big = await send("/m/api/pair", { token: "a".repeat(5000) }).catch(() => null);
    expect(big === null || big.status === 413).toBe(true);
    expect(listDevices()).toHaveLength(0);
    expect((await pair(token)).status).toBe(200);
  });

  it("rate limits repeated wrong codes", async () => {
    for (let i = 0; i < 5; i += 1) expect((await pair("a".repeat(26))).status).toBe(401);
    const blocked = await pair("a".repeat(26));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await pair(createPairingToken().token)).status).toBe(200);
  });

  it("pairs only over HTTPS, keeping the code, and never serves that phone over plain HTTP", async () => {
    const { token } = createPairingToken();
    const plain = { "x-forwarded-proto": "http" };
    expect((await pair(token, plain)).status).toBe(426);
    expect(listDevices()).toHaveLength(0);
    const cookie = cookieOf(await pair(token));
    expect((await get("/m/api/access", cookie, plain)).status).toBe(401);
    expect((await get("/api/media?account=a&path=b.jpg", cookie, plain)).status).toBe(401);
    expect((await get("/m/api/access", cookie)).status).toBe(200);
  });

  it("refuses a Drive key it can't read, keeping the code", async () => {
    const { token } = createPairingToken();
    expect((await pair(token, {}, "nonsense")).status).toBe(400);
    expect((await pair(token)).status).toBe(200);
  });

  it("logs a phone out and clears the cookie", async () => {
    const cookie = await pairPhone();
    const out = await send("/m/api/logout", "{}", cookie);
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(listDevices()).toHaveLength(0);
    expect((await get("/api/media?account=a&path=b.jpg", cookie)).status).toBe(401);
    expect(upstreamHits).toBe(0);
  });
});

describe("remote downloads via mobile hooks", () => {
  it("rejects invalid handles, reserved folder names, and invalid post URLs with 400", async () => {
    const cookie = await pairPhone(true);
    expect((await download(cookie, account, { "content-type": "text/plain" })).status).toBe(400);
    const named = (name: string, kind = "both", more: object = {}) => ({ mode: "account", account: name, kind, ...more });
    const post = (link: string) => ({ mode: "post", url: link });
    for (const bad of [
      "{bad json",
      named("bad-handle"),
      named("a".repeat(16)),
      named("src"),
      named("docs", "image"),
      named("con", "video"),
      named("alice", "all"),
      named("alice", "both", { extra: 1 }),
      post("https://evil.com/alice/status/123"),
      post("https://x.com/i/status/123"),
      post("https://x.com/src/status/123"),
      post("https://x.com/alice/status/abc"),
      post("https://x.com/alice/media"),
    ]) {
      expect((await download(cookie, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(runner.calls).toHaveLength(0);
  });

  it("enqueues a whole account as one pass and exposes live status", async () => {
    const cookie = await pairPhone(true);
    const res = await download(cookie, { ...account, account: "@alice_art" });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ ok: true, runId: expect.stringMatching(/_alice_art$/) });
    expect(await queueModule.runQueue.waitFor(data.runId)).toMatchObject({ status: "done", remote: true });
    expect(stepCalls().map((argv) => argv.at(-1))).toEqual(["https://x.com/alice_art/media"]);

    const status = await getJson<{ canDownload: boolean; runs: { id: string }[] }>("/m/api/downloads", cookie);
    expect(status.canDownload).toBe(true);
    const listed = status.runs.find((entry) => entry.id === data.runId);
    const counts = { saved: 2, skipped: 1, failed: 0 };
    expect(listed).toMatchObject({ id: data.runId, account: "alice_art", status: "done", remote: true, counts });
    // Must not expose desktop paths or argv in mobile status.
    expect(JSON.stringify(listed)).not.toContain("galleryDlPath");
    expect(JSON.stringify(listed)).not.toContain("--cookies-from-browser");
  });

  it("enqueues single-post downloads with rebuilt canonical URL into <handle>/Image and <handle>/Video", async () => {
    const cookie = await pairPhone(true);
    const res = await download(cookie, {
      mode: "post",
      url: "https://mobile.twitter.com/alice_art/status/1834220145123456789?s=20&t=xyz",
    });
    expect(res.status).toBe(200);
    expect(await finished(res)).toMatchObject({ status: "done", spec: { postId: "1834220145123456789" } });
    expect(runner.calls).toHaveLength(1);
    const directory = runner.calls[0]!.find((token) => token.startsWith("directory="));
    for (const folder of ["Image", "Video"]) expect(directory).toContain(`["alice_art","${folder}"]`);
    expect(runner.calls[0]).toContain(`${box.media}/alice_art/archive.sqlite3`);
    expect(runner.calls[0]!.at(-1)).toBe("https://x.com/alice_art/status/1834220145123456789");
  });

  const form = (overrides: object) => ({
    site: "x",
    media: "images",
    simulate: false,
    advanced: { ...DEFAULT_ADVANCED, cookies: { browser: "firefox" } },
    ...overrides,
  });

  it("checks the full desktop form for every site as the desktop does, and decides the folder layout itself", async () => {
    {
      const cookie = await pairPhone(true);
      const desktopSpec = form({ site: "instagram", account: "https://www.instagram.com/some.artist/", layout: { kind: "byTypeYear" } });
      const res = await download(cookie, { mode: "run", spec: desktopSpec });
      expect(res.status).toBe(200);
      const spec = { site: "instagram", account: "some.artist", layout: { kind: "byType" } };
      expect(await finished(res)).toMatchObject({ remote: true, spec });
      expect(stepCalls().at(-1)!.at(-1)).toBe("https://www.instagram.com/some.artist/");

      for (const bad of [
        { site: "myspace" },
        { account: "https://x.com/not_instagram" },
        { folder: "src" },
        { site: "url", account: "ftp://example.com/" },
        { postId: "123" },
      ]) {
        const refused = await download(cookie, { mode: "run", spec: { ...desktopSpec, ...bad } });
        expect(refused.status, JSON.stringify(bad)).toBe(400);
      }
    }

    {
      const cookie = await pairPhone(true);
      const start = async (body: unknown) => {
        const res = await download(cookie, body);
        expect(res.status).toBe(200);
        return finished(res);
      };
      await put(box.media, "phone_flat/1_1.jpg");
      const run = await start({ mode: "run", spec: form({ account: "phone_flat", layout: { kind: "byMonth" } }) });
      expect(run?.spec.layout).toEqual({ kind: "flat" });
      expect(runner.calls.some((argv) => argv.includes('directory=["phone_flat"]'))).toBe(true);
      const post = await start({ mode: "post", url: "https://x.com/phone_flat/status/1834220145123456789" });
      expect(post?.spec.layout).toEqual({ kind: "flat" });
    }

    {
      const cookie = await pairPhone(true);
      const named = await download(cookie, { mode: "account", site: "reddit", account: "someone", kind: "image" });
      expect((await finished(named))?.spec).toMatchObject({ site: "reddit", account: "someone" });
      const link = await download(cookie, { mode: "link", url: "https://example.com/gallery/42", kind: "both" });
      expect((await finished(link))?.spec).toMatchObject({ site: "url", account: "https://example.com/gallery/42", media: "all" });
      expect((await download(cookie, { mode: "link", url: "javascript:alert(1)", kind: "both" })).status).toBe(400);
      const badSite = { mode: "account", site: "url", account: "https://example.com/", kind: "both" };
      expect((await download(cookie, badSite)).status).toBe(400);
    }
  });

  it("tells a phone from before TikTok and stories what it always did, and takes its TikTok links as accounts", async () => {
    const cookie = await pairPhone(true);
    const knows = { [PHONE_KNOWS_HEADER]: PHONE_KNOWS.join(",") };
    const ask = async <T>(path: string, headers: Record<string, string> = {}) => (await (await get(path, cookie, headers)).json()) as T;
    await put(box.media, "new_phone/Video/1.mp4");
    await putArchive(box.media, "new_phone", ["tiktok7300000000000000001_1_v1"]);
    const link = "https://www.tiktok.com/@old_phone";
    const started = await finished(await download(cookie, { mode: "run", spec: form({ layout: { kind: "byType" }, site: "url", account: link, folder: "tiktok.com__old_phone" }) }));
    expect(started?.spec).toMatchObject({ site: "tiktok", account: "old_phone" });
    expect(folderNameFor(started!.spec)).toBe("old_phone");

    const newer = await download(cookie, { mode: "run", spec: form({ layout: { kind: "byType" }, site: "tiktok", account: "new_phone", content: ["stories", "posts"] }) }, knows);
    expect((await finished(newer))?.steps.map(({ label }) => label)).toEqual(["stories", "images"]);

    type Runs = { runs: { account: string; site: string; content?: string[] }[] };
    const siteIn = ({ runs }: Runs, account: string) => runs.find((run) => run.account === account)?.site;
    expect(siteIn(await ask<Runs>("/m/api/downloads"), "new_phone")).toBe("url");
    expect(siteIn(await ask<Runs>("/m/api/downloads", knows), "new_phone")).toBe("tiktok");
    expect((await ask<{ knows: string[] }>("/m/api/access", knows)).knows).toEqual([...PHONE_KNOWS]);

    type Index = { version: string; accounts: { folder: string; site?: string }[]; full?: boolean };
    const [before, after] = [await ask<Index>("/m/api/offline/index"), await ask<Index>("/m/api/offline/index", knows)];
    const site = ({ accounts }: Index) => accounts.find(({ folder }) => folder === "new_phone")?.site;
    expect([site(before), site(after)]).toEqual(["url", "tiktok"]);
    expect(before.version).not.toBe(after.version);
  });

  it("answers the account hint for a paired phone, even without download permission", async () => {
    expect((await get("/m/api/downloads/hint?site=x&account=alice")).status).toBe(401);
    const cookie = await pairPhone();
    const hint = async (query: string) => (await getJson(`/m/api/downloads/hint?${query}`, cookie)).hint;
    expect(await hint("site=x&account=new_person")).toMatchObject({ kind: "new", folder: "new_person" });
    expect(await hint("site=x&account=alice&folder=src")).toMatchObject({ kind: "reserved" });
    expect(await hint("site=nope&account=alice")).toEqual({ kind: "empty" });
  });

  it("lists the whole library for a paired phone, and says there are no automatic offline copies", async () => {
    const cookie = await pairPhone();
    const index = await getJson<{ enabled: boolean; version: string; files: unknown[] }>("/m/api/offline/index", cookie);
    expect(index.enabled).toBe(false);
    // A PC before 1.1.41 sent "disabled" and no files; phones read that as "nothing listed".
    expect(index.version).not.toBe("disabled");
    expect(Array.isArray(index.files)).toBe(true);
    // What a phone app from before the copies were removed asks next.
    expect(await getJson("/m/api/offline/plan?since=4&epoch=abc", cookie)).toMatchObject({ enabled: false, full: true, entries: [], removed: [] });
    expect((await get("/m/api/offline/file?account=alice&path=Image%2F1_1.png", cookie)).status).toBe(403);
  });

  it("makes a thumbnail of any file, and a copy in the quality a phone asks for", async () => {
    {
      const path = "/m/api/offline/thumb?account=thumb_acct&path=Image%2F1_1.png";
      expect((await get(path)).status).toBe(401);
      const cookie = await pairPhone();
      await store.saveSettings({ mediaRoot: box.media });
      const sharp = (await import("sharp")).default;
      await put(box.media, "thumb_acct/Image/1_1.png", await sharp({ create: { width: 900, height: 600, channels: 3, background: "#4080c0" } }).png().toBuffer());
      const thumb = await get(path, cookie);
      expect([thumb.status, thumb.headers.get("content-type")]).toEqual([200, "image/webp"]);
      expect((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).width).toBe(320);
      expect((await get("/m/api/offline/thumb?account=..&path=1_1.png", cookie)).status).toBeGreaterThanOrEqual(400);
    }

    {
      const path = "/m/api/media/copy?account=alice&path=Image%2F1_1.png";
      expect((await get(path)).status).toBe(401);
      const cookie = await pairPhone();
      await store.saveSettings({ mediaRoot: box.media });
      const sharp = (await import("sharp")).default;
      const size = { width: 2600, height: 1700 };
      const picture = await sharp({ create: { ...size, channels: 3, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 20 } } }).blur(2).png().toBuffer();
      const { size: bytes, mtimeMs } = await stat(await put(box.media, "alice/Image/1_1.png", picture));
      const v = `${bytes.toString(16)}-${Math.floor(mtimeMs).toString(16)}`;
      const state = (res: Response) => `${res.status} ${res.headers.get("x-grabberx-copy")}`;

      expect((await get(`${path}&v=${v}&quality=tiny`, cookie)).status).toBe(400);
      expect(state(await get(`${path}&v=1-1&quality=compact`, cookie))).toBe("409 changed");

      const { getCopyMaker } = await import("@/server/offline/copy-maker");
      const waiting = vi.spyOn(getCopyMaker(), "request").mockResolvedValueOnce("preparing");
      // A download must never save that answer as the file.
      expect(state(await get(`${path}&v=${v}&quality=compact`, cookie))).toBe("503 preparing");
      waiting.mockRestore();

      const ask = () => fetch(url(`${path}&v=${v}&quality=compact`), { method: "HEAD", headers: { ...TLS, cookie } });
      let head = await ask();
      while (head.status === 202) head = await ask();
      expect(state(head)).toBe("200 ready");
      const copy = Buffer.from(await (await get(`${path}&v=${v}&quality=compact`, cookie)).arrayBuffer());
      expect(copy.length).toBe(Number(head.headers.get("content-length")));
      expect(copy.length).toBeLessThan(bytes);
      expect((await sharp(copy).metadata()).width).toBeLessThanOrEqual(1920);
    }
  }, 30_000);

  // Starts and kills real process trees, which takes longer than the default on a busy machine.
  it("stops only phone-started runs via taskkill + .part cleanup, and refuses desktop runs", { timeout: 20_000 }, async () => {
    const cookie = await pairPhone(true);
    runner.mode = "tree";
    const stop = (runId: string) => send("/m/api/downloads/stop", { runId }, cookie);
    const desktop = await desktopRun("desktop_acct");
    expect((await stop(desktop.id)).status).toBe(403);
    await queueModule.runQueue.stop(desktop.id);

    await put(box.media, "remote_stop/Image/1834220145_1.jpg.part", "partial");
    const res = await download(cookie, { ...account, account: "remote_stop", kind: "image" });
    expect(res.status).toBe(200);
    const { runId } = (await res.json()) as { runId: string };
    // Wait briefly so the fake tree spawns before stopping.
    await settle();
    expect((await stop(runId)).status).toBe(200);
    expect((await store.getRun(runId))?.status).toBe("stopped");
    expect(await readdir(join(box.media, "remote_stop", "Image"))).toEqual([]);
  });
});

describe("Google Drive access for a phone", () => {
  const publicKey = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const ask = (cookie: string, body: unknown) => send("/m/api/drive/access", body, cookie);
  const secrets = ["client-9", "secret-9", "refresh-9"];

  beforeEach(async () => {
    const home = process.env.GATHER_HOME!;
    await writeFile(join(home, "drive-auth.json"), JSON.stringify({ clientId: "client-9", clientSecret: "secret-9", refreshToken: "refresh-9", expired: false }));
    await saveDriveSettings({ enabled: true });
    await saveDriveRootFolderId("root-9");
    await createDriveKey();
  });

  it("gives Drive to no phone whose switch is off, and asks one that paired without a key to pair again", async () => {
    {
      const key = publicKey();
      expect((await ask("", { publicKey: key })).status).toBe(401);
      const cookie = await pairPhone(true);
      for (const permission of ["canFavorite", "canManageRuns", "canManageFiles", "canChangeSettings"] as const) await grant(permission);
      const refused = await ask(cookie, { publicKey: key });
      expect(refused.status).toBe(403);
      const body = (await refused.json()) as { error: string; sealed?: unknown };
      expect(body.error).toContain("Can view Google Drive away from the PC");
      expect(Object.keys(body)).not.toContain("sealed");
    }

    {
      const cookie = await pairPhone();
      await grant("canUseDrive");
      const refused = await ask(cookie, { publicKey: publicKey() });
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toContain("Pair this phone again");
    }
  });

  it("seals Drive to the phone's own key, refuses a second one, and says so when the key file is damaged", async () => {
    {
      const key = publicKey();
      const cookie = await pairPhone(false, key);
      await grant("canUseDrive");
      expect((await ask(cookie, { publicKey: "nonsense" })).status).toBe(400);
      // A copied session posting its own key first gets nothing, and doesn't shut out the phone.
      expect((await ask(cookie, { publicKey: publicKey() })).status).toBe(409);
      const first = await ask(cookie, { publicKey: key, held: null });
      expect(first.status).toBe(200);
      const text = await first.text();
      for (const secret of secrets) expect(text).not.toContain(secret);
      const { id, sealed } = JSON.parse(text) as { id: string; sealed: object };
      expect(Object.keys(sealed).sort()).toEqual(["data", "ephemeral", "nonce"]);
      expect(await (await ask(cookie, { publicKey: key, held: id })).json()).toEqual({ ok: true, id });
      // The same key in another spelling is still the same phone.
      expect((await ask(cookie, { publicKey: key.replaceAll("+", "-").replaceAll("/", "_"), held: id })).status).toBe(200);

      await setDevicePermission(listDevices()[0]!.id, "canUseDrive", false);
      expect((await ask(cookie, { publicKey: key, held: null })).status).toBe(403);
    }

    {
      const key = publicKey();
      const cookie = await pairPhone(false, key);
      await grant("canUseDrive");
      await writeFile(join(process.env.GATHER_HOME!, "drive-key.json"), "{damaged");
      expect((await ask(cookie, { publicKey: key })).status).toBe(503);
    }
  });
});

describe("phone actions on runs and history", () => {
  it("reports the phone's switches and refuses each action until its switch is on", { timeout: 20_000 }, async () => {
    expect((await get("/m/api/access")).status).toBe(401);
    const cookie = await pairPhone();
    const access = async () => (await getJson("/m/api/access", cookie)).access;
    const none = { canDownload: false, canFavorite: false, canManageRuns: false, canManageFiles: false, canAddFiles: false, canChangeSettings: false, canUseDrive: false };
    expect(await access()).toEqual(none);
    // Beside the switches, so a phone from before it was there finds them as they always were.
    expect((await getJson("/m/api/access", cookie)).limits).toEqual({ transfers: 128, parallel: 128 });

    runner.mode = "tree";
    const run = await desktopRun("act_acct");
    expect((await act("", { action: "runs.stopAll" })).status).toBe(401);
    expect((await act(cookie, { action: "runs.stopAll" }, { origin: "http://evil.example" })).status).toBe(403);
    expect((await act(cookie, { action: "nope" })).status).toBe(400);
    expect((await act(cookie, { action: "run.stop", runId: run.id, extra: 1 })).status).toBe(400);
    const refused = await act(cookie, { action: "run.stop", runId: run.id });
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain("Can manage runs and history");
    expect((await act(cookie, { action: "run.again", runId: run.id })).status).toBe(403);

    // "Can start downloads" alone still may not stop a run the desktop started.
    await setDevicePermission(listDevices()[0]!.id, "canDownload", true);
    expect((await act(cookie, { action: "run.stop", runId: run.id })).status).toBe(403);
    await grant("canManageRuns");
    expect(await access()).toEqual({ ...none, canDownload: true, canManageRuns: true });
    await settle();
    expect((await act(cookie, { action: "run.stop", runId: run.id })).status).toBe(200);
    await expect.poll(async () => (await store.getRun(run.id))?.status).toBe("stopped");

    const again = await act(cookie, { action: "run.again", runId: run.id });
    expect(again.status).toBe(200);
    const { runId: againId } = (await again.json()) as { runId: string };
    expect(queueModule.runQueue.get(againId)?.remote).toBe(true);
    expect((await act(cookie, { action: "runs.stopAll" })).status).toBe(200);
    await expect.poll(async () => (await store.getRun(againId))?.status).toBe("stopped");

    expect((await act(cookie, { action: "run.delete", runId: run.id })).status).toBe(200);
    expect(await store.getRun(run.id)).toBeUndefined();
    expect((await act(cookie, { action: "runs.clearHistory" })).status).toBe(200);
    expect(await store.getRun(againId)).toBeUndefined();
    expect(upstreamHits).toBe(0);
  });
});

describe("phone actions on files, accounts and settings", () => {
  it('lists and plays the processed videos for a paired phone, and deletes them only with "Can change settings"', async () => {
    const base = "a".repeat(40);
    const key = `${base}-60000`;
    const dir = join(process.env.GATHER_HOME!, "smooth-cache");
    await put(dir, `${key}.mp4`, "0123456789");
    const at = Date.now();
    const meta = { account: "smooth_acct", path: "Video/1_1.mp4", version: "v", base, fps: 60 };
    await put(dir, `${key}.json`, JSON.stringify({ ...meta, madeWith: "open-svpflow Balanced, 60 fps", createdAt: at, watchedAt: at }));

    expect((await get("/m/api/smooth")).status).toBe(401);
    expect((await get(`/m/api/smooth/file?key=${key}`)).status).toBe(401);
    const cookie = await pairPhone();
    const listed = async () => (await getJson<{ library: { items: object[] } }>("/m/api/smooth", cookie)).library.items;

    expect(await listed()).toEqual([expect.objectContaining({ id: key, bytes: 10, state: "saved" })]);
    const part = await get(`/m/api/smooth/file?key=${key}`, cookie, { range: "bytes=2-5" });
    expect([part.status, part.headers.get("content-type"), await part.text()]).toEqual([206, "video/mp4", "2345"]);
    // The phone keeps pieces of a copy and tells versions under one key apart by this.
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(part.headers.get("etag")).toMatch(/^"a-[0-9a-z]+"$/);
    expect((await get("/m/api/smooth/file?key=..%2Fsettings", cookie)).status).toBe(400);
    expect((await get(`/m/api/smooth/file?key=${"b".repeat(40)}-60000`, cookie)).status).toBe(404);

    expect((await act(cookie, { action: "smooth.delete", id: key })).status).toBe(403);
    expect((await act(cookie, { action: "smooth.clear" })).status).toBe(403);
    await grant("canChangeSettings");
    expect((await act(cookie, { action: "smooth.delete", id: "../settings" })).status).toBe(400);
    expect((await act(cookie, { action: "smooth.stop", id: key })).status).toBe(200);
    expect(await listed()).toHaveLength(1);
    expect((await act(cookie, { action: "smooth.delete", id: key })).status).toBe(200);
    expect(await listed()).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
    expect(upstreamHits).toBe(0);
  });

  it('says what the PC stores, and clears or limits it only with "Can change settings"', async () => {
    expect((await get("/m/api/storage")).status).toBe(401);
    const cookie = await pairPhone();
    const thumbs = join(process.env.GATHER_HOME!, "thumbs");
    await put(thumbs, "aa.webp", "0123456789");
    const read = async () => (await getJson<{ storage: PcStorage }>("/m/api/storage", cookie)).storage;
    const held = async () => pcItem(await read(), "thumbs");
    expect(pcStorageSchema.safeParse(await read()).success).toBe(true);
    expect((await held())?.bytes).toBeGreaterThanOrEqual(10);

    const clear = { action: "storage.clear", id: "thumbs" };
    const limit = { action: "storage.limit", id: "thumbs", limitMB: 2048 };
    for (const body of [clear, limit]) expect((await act(cookie, body)).status, body.action).toBe(403);
    await grant("canChangeSettings");
    expect((await act(cookie, limit)).status).toBe(200);
    expect((await held())?.limitMB).toBe(2048);
    expect((await act(cookie, clear)).status).toBe(200);
    expect((await held())?.bytes).toBe(0);
    // Nothing outside the list can be named.
    for (const id of ["appData", "driveKept", "../thumbs"]) expect((await act(cookie, { action: "storage.clear", id })).status, id).toBe(400);
    expect((await act(cookie, { ...limit, limitMB: 1 })).status).toBeGreaterThanOrEqual(400);
    expect(upstreamHits).toBe(0);
  });

  it('shows and changes Google Drive sync only with "Can change settings", and never its credentials', async () => {
    const { saveDriveCredentials } = await import("@/server/drive/auth");
    const { stopDriveEngine } = await import("@/server/drive/engine");
    await saveDriveCredentials({ clientId: "phone-test.apps.googleusercontent.com", clientSecret: "phone-secret" });
    const cookie = await pairPhone();
    const read = async () => (await getJson("/m/api/settings", cookie)).drive;
    const enable = { action: "drive.save", patch: { enabled: true } };
    try {
      expect(await read()).toMatchObject({ enabled: false, signedIn: false, accounts: [] });
      for (const body of [enable, { action: "drive.sync" }, { action: "drive.clearCache" }]) {
        expect((await act(cookie, body)).status, body.action).toBe(403);
      }
      await grant("canChangeSettings");
      expect((await act(cookie, { action: "drive.save", patch: { rootFolderId: "elsewhere" } })).status).toBe(400);
      expect((await act(cookie, enable)).status).toBe(200);
      expect((await act(cookie, { action: "drive.sync" })).status).toBe(200);
      const on = await read();
      expect(on).toMatchObject({ enabled: true, signedIn: false, headline: "Not signed in to Google Drive." });
      expect(JSON.stringify(on)).not.toMatch(/phone-test|phone-secret/);
    } finally {
      await stopDriveEngine();
    }
    expect(upstreamHits).toBe(0);
  });

  it('recycles files only with "Can delete and rename", and never outside the account', async () => {
    const dir = join(box.media, "files_acct", "Image");
    for (const name of ["1800000001_1.png", "1800000002_1.png"]) await put(dir, name);
    const cookie = await pairPhone();
    const remove = { action: "files.delete", account: "files_acct", paths: ["Image/1800000001_1.png"] };
    expect((await act(cookie, remove)).status).toBe(403);
    expect(recycled).toEqual([]);

    await grant("canManageFiles");
    const outside = "../files_acct/Image/1800000002_1.png";
    const result = await act(cookie, { ...remove, paths: ["Image/1800000001_1.png", outside, "Image/nope.png"] });
    expect(result.status).toBe(200);
    // A path that is already gone counts as deleted, so the phone drops it from its list.
    const deleted = ["Image/nope.png", "Image/1800000001_1.png"];
    expect(await result.json()).toEqual({ ok: true, deleted, failed: [outside] });
    expect(await readdir(dir)).toEqual(["1800000002_1.png"]);
    expect(recycled).toHaveLength(1);

    // Undo puts it back; a path outside the account or never deleted stays failed.
    const restore = { action: "files.restore", account: "files_acct", paths: ["Image/1800000001_1.png", outside, "Image/nope.png"] };
    const back = await act(cookie, restore);
    expect([back.status, await back.json()]).toEqual([200, { ok: true, restored: ["Image/1800000001_1.png"], failed: [outside, "Image/nope.png"] }]);
    expect((await readdir(dir)).sort()).toEqual(["1800000001_1.png", "1800000002_1.png"]);
  });

  it('finds duplicates for a phone that may delete, and leaves deleted files out of the result', async () => {
    const dir = join(box.media, "dupes_acct", "Image");
    await put(join(box.media, "dupes_acct"), "archive.sqlite3", "");
    for (const name of ["1800000001_1.mp4", "1800000002_1.mp4"]) await put(dir, name, "the same bytes");
    const cookie = await pairPhone();
    expect((await get("/m/api/duplicates")).status).toBe(401);
    expect(await getJson("/m/api/duplicates", cookie)).toEqual({ ok: true, scan: { state: "idle" } });
    expect((await act(cookie, { action: "duplicates.scan" })).status).toBe(403);

    await grant("canManageFiles");
    expect((await act(cookie, { action: "duplicates.scan" })).status).toBe(200);
    type Scan = { state: string; groups?: { files: { path: string }[] }[] };
    let scan: Scan = { state: "running" };
    for (let tries = 0; tries < 100 && scan.state === "running"; tries++) {
      await settle();
      scan = (await getJson<{ scan: Scan }>("/m/api/duplicates", cookie)).scan;
    }
    expect(scan.state).toBe("done");
    expect(scan.groups?.[0]?.files.map((file) => file.path).sort()).toEqual(["Image/1800000001_1.mp4", "Image/1800000002_1.mp4"]);

    expect((await act(cookie, { action: "files.delete", account: "dupes_acct", paths: ["Image/1800000002_1.mp4"] })).status).toBe(200);
    expect((await getJson<{ scan: Scan }>("/m/api/duplicates", cookie)).scan.groups).toEqual([]);
  });

  it("serves a file's caption and post link from the metadata saved beside it", async () => {
    const dir = join(box.media, "meta_acct", "Image");
    await put(dir, "1800000003_1.jpg");
    await put(dir, "1800000003_1.jpg.json", '{"category": "twitter", "tweet_id": 1800000000000000003, "author": {"name": "meta"}, "content": "A caption", "date": "2024-01-02 03:04:05"}');
    await put(dir, "1800000004_1.jpg");
    const cookie = await pairPhone();
    const post = async (path: string) => (await getJson(`/m/api/post?account=meta_acct&path=${encodeURIComponent(path)}`, cookie)).post;
    expect(await post("Image/1800000003_1.jpg")).toEqual({
      caption: "A caption",
      postedAt: Date.UTC(2024, 0, 2, 3, 4, 5),
      url: "https://x.com/meta/status/1800000000000000003",
    });
    expect(await post("Image/1800000004_1.jpg")).toBeNull();
    expect(await post("../meta_acct/Image/1800000003_1.jpg")).toBeNull();
  });

  it("deletes a whole folder and brings it back only when this phone may delete, and removes an emptied one when asked to", async () => {
    await put(box.media, "gone_acct/archive.sqlite3", "");
    await put(box.media, "gone_acct/Image/1_1.jpg");
    const cookie = await pairPhone();
    const remove = { action: "account.delete", account: "gone_acct" };
    expect((await act("", remove)).status).toBe(401);
    expect((await act(cookie, remove)).status).toBe(403);
    expect((await act(cookie, { ...remove, action: "account.restore" })).status).toBe(403);
    await grant("canManageFiles");
    for (const account of ["..", "../library", "a/b", "src", "missing_acct", ""]) {
      expect((await act(cookie, { ...remove, account })).ok, account).toBe(false);
    }
    const gone = await act(cookie, remove);
    expect([gone.status, await gone.json()]).toEqual([200, { ok: true, folder: "gone_acct" }]);
    expect(await readdir(box.media)).not.toContain("gone_acct");
    expect((await act(cookie, { ...remove, action: "account.restore" })).status).toBe(200);
    expect(await readdir(join(box.media, "gone_acct", "Image"))).toEqual(["1_1.jpg"]);

    await grant("canChangeSettings");
    expect((await act(cookie, { action: "settings.save", patch: { removeEmptyAccounts: true } })).status).toBe(200);
    const last = await act(cookie, { action: "files.delete", account: "gone_acct", paths: ["Image/1_1.jpg"] });
    expect(await last.json()).toEqual({ ok: true, deleted: ["Image/1_1.jpg"], failed: [], folderRemoved: true });
    expect(await readdir(box.media)).not.toContain("gone_acct");
    expect(await (await act(cookie, { action: "files.restore", account: "gone_acct", paths: ["Image/1_1.jpg"] })).json()).toMatchObject({ restored: ["Image/1_1.jpg"] });
    await store.saveSettings({ removeEmptyAccounts: false });
  });

  it("shows a phone a folder of two sites and splits it only when it may", async () => {
    await put(box.media, "both_acct/Image/3400000000000000001.jpg", "ig");
    await put(box.media, "both_acct/Image/1800000000000000001_1.jpg", "x");
    await writeArchiveFile(join(box.media, "both_acct/archive.sqlite3"), ["instagram3400000000000000001", "twitter1800000000000000001_1"]);
    const cookie = await pairPhone();
    expect(await getJson("/m/api/account?account=both_acct", cookie)).toMatchObject({ mixedSites: ["x", "instagram"] });
    const states = await getJson<{ accounts: { folder: string; mixedSites?: string[] }[] }>("/m/api/account", cookie);
    expect(states.accounts.filter((state) => state.mixedSites).map((state) => state.folder)).toEqual(["both_acct"]);
    const plan = await getJson("/m/api/account?account=both_acct&split=1", cookie);
    expect(plan).toMatchObject({ ok: true, plan: { groups: [{ site: "x", keep: true, files: 1 }, { site: "instagram", folder: "both_acct_instagram", files: 1 }] } });

    const split = { action: "account.split", account: "both_acct", targets: { instagram: "both_ig" } };
    expect((await act(cookie, split)).status).toBe(403);
    await grant("canManageFiles");
    expect((await act(cookie, { ...split, targets: { instagram: "../out" } })).status).toBe(409);
    expect((await act(cookie, { ...split, targets: { myspace: "both_ig" } })).status).toBe(400);
    const done = await act(cookie, split);
    expect([done.status, await done.json()]).toMatchObject([200, { ok: true, folder: "both_acct", split: { created: [{ site: "instagram", folder: "both_ig", files: 1 }] } }]);
    expect(await readdir(join(box.media, "both_ig", "Image"))).toEqual(["3400000000000000001.jpg"]);
    expect(await getJson("/m/api/account?account=both_acct", cookie)).not.toHaveProperty("mixedSites");
    expect((await get("/m/api/account?account=both_acct&split=1", cookie)).status).toBe(409);
  });

  it("lets a phone say whose an album is, and what its updates get, with the switches for that", async () => {
    for (const folder of ["who_acct", "taken_acct"]) {
      await putArchive(box.media, folder, []);
      await put(box.media, `${folder}/Image/1800000000000000001_1.jpg`);
    }
    const cookie = await pairPhone();
    const set = (linked: object, account = "who_acct") => act(cookie, { action: "account.set", account, linked });
    const source = async () => (await getJson<{ source?: object }>("/m/api/account?account=who_acct&source=1", cookie)).source;
    expect((await set({ site: "instagram", account: "alice" })).status).toBe(403);
    await grant("canManageFiles");
    const done = await set({ site: "url", account: "https://www.instagram.com/alice/" });
    expect([done.status, await done.json()]).toMatchObject([200, { ok: true, folder: "who_acct", linked: { site: "instagram", account: "alice" }, reads: "all" }]);
    expect(await source()).toEqual({ site: "instagram", account: "alice" });
    const twice = await set({ site: "instagram", account: "@Alice" }, "taken_acct");
    expect([twice.status, await twice.json()]).toEqual([409, { ok: false, field: "account", error: expect.stringContaining('"who_acct"') }]);

    const takes = async () => (await getJson<{ takes: object[] }>("/m/api/takes?account=who_acct", cookie)).takes;
    expect((await get("/m/api/takes?account=who_acct")).status).toBe(401);
    expect(await takes()).toEqual([{ folder: "who_acct", site: "instagram", content: ["posts"], media: "all" }]);
    const choose = (take: object) => act(cookie, { action: "accounts.take", accounts: ["who_acct"], take });
    const stories = { content: { stories: true }, media: "images" };
    expect((await choose(stories)).status).toBe(403);
    for (const { id } of listDevices()) await setDevicePermission(id, "canDownload", true);
    expect((await choose(stories)).status).toBe(200);
    const saved = [{ folder: "who_acct", site: "instagram", content: ["stories", "posts"], media: "images" }];
    expect(await takes()).toEqual(saved);
    expect((await choose({ content: { stories: false, posts: false } })).status).toBe(409);
    expect((await choose({ media: "music" })).status).toBe(400);

    // This once: the update gets posts alone, and the next one what was set.
    const update = await act(cookie, { action: "account.update", account: "who_acct", take: { content: { stories: false }, media: "videos", once: true } });
    const run = await finished(update);
    expect(run?.spec).toMatchObject({ site: "instagram", account: "alice", media: "videos", ownMedia: "images", ownContent: ["stories", "posts"] });
    expect(run?.spec.content).toBeUndefined();
    expect(await takes()).toEqual(saved);
  });

  it('renames a folder with "Can delete and rename" and saves only the settings a phone may change', async () => {
    await mkdir(join(box.media, "rename_me", "Image"), { recursive: true });
    const cookie = await pairPhone();
    const rename = (from: string, to: string) => act(cookie, { action: "account.rename", account: from, to });
    const save = (patch: object, action = "settings.save") => act(cookie, { action, patch });
    expect((await rename("rename_me", "renamed")).status).toBe(403);
    expect((await save({ concurrency: 2 })).status).toBe(403);

    await grant("canManageFiles");
    const renamed = await rename("rename_me", "renamed");
    expect([renamed.status, await renamed.json()]).toEqual([200, { ok: true, folder: "renamed" }]);
    expect(await readdir(box.media)).toContain("renamed");
    await mkdir(join(box.media, "other_acct"));
    for (const to of ["../escape", "a/b", "a\b", "src", ".gather", "node_modules", "other_acct", "..", "con"]) {
      const refused = await rename("renamed", to);
      expect([400, 409], `${to} answered ${refused.status}`).toContain(refused.status);
    }
    expect(await readdir(box.media)).toEqual(expect.arrayContaining(["other_acct", "renamed"]));
    expect(await readdir(join(box.media, ".."))).not.toContain("escape");

    await grant("canChangeSettings");
    // A program or folder on the PC is never a phone's to choose, even with the switch on.
    for (const patch of [{ galleryDlPath: "C:/evil.exe" }, { mediaRoot: "C:/" }, { closeToTray: false }]) {
      expect((await save(patch)).status, JSON.stringify(patch)).toBe(400);
    }
    const tooMany = await save({ concurrency: 9 });
    expect(tooMany.status).toBe(400);
    expect((await tooMany.json()).error).toMatch(/three/);
    expect((await save({ concurrency: 2, historyRetention: 50 })).status).toBe(200);
    expect(await store.getSettings()).toMatchObject({ concurrency: 2, historyRetention: 50 });
    expect((await act(cookie, { action: "account.pause", account: "renamed", paused: true })).status).toBe(200);
    expect((await store.getSettings()).pausedAccounts).toEqual(["renamed"]);
    // An older phone app's switch for the automatic offline copies.
    const copies = await save({ enabled: true }, "offline.save");
    expect(copies.status).toBe(400);
    expect((await copies.json()).error).toMatch(/Update grabberX/);
    expect(upstreamHits).toBe(0);
  });

  it("updates an account with limits, and refuses limits that don't make sense", async () => {
    await mkdir(join(box.media, "limit_acct", "Image"), { recursive: true });
    await writeArchiveFile(join(box.media, "limit_acct", "archive.sqlite3"), ["twitter1800000000000000001_1"]);
    const cookie = await pairPhone(true);
    const update = (limit?: unknown) => act(cookie, { action: "account.update", account: "limit_acct", ...(limit ? { limit } : {}) });
    expect((await update({ kind: "newest", files: 0 })).status).toBe(400);
    expect((await update({ kind: "between", from: "2026-06-01", to: "2026-01-01" })).status).toBe(400);

    const newest = await update({ kind: "newest", files: 5 });
    expect(newest.status).toBe(200);
    const first = (await finished(newest))!;
    expect(first.spec.advanced.range).toBe(5);
    expect(first.spec.dateFrom).toBeUndefined();

    const window = await update({ kind: "between", from: "2026-01-01", to: "2026-06-30" });
    expect(window.status).toBe(200);
    const second = (await finished(window))!;
    expect(second.spec).toMatchObject({ dateFrom: "2026-01-01", dateTo: "2026-06-30" });
    expect(second.spec.advanced.range).toBeUndefined();
    expect(second.spec.advanced.abortAfterSkipped).toBeUndefined();
    expect(stepCalls().some((argv) => argv.includes("--date-after"))).toBe(true);
  });
});

describe("reads a phone's screens ask for", () => {
  it("serves history, one run, settings and an account only to a paired phone", async () => {
    for (const path of ["/m/api/history", "/m/api/history/nope", "/m/api/settings", "/m/api/account?account=a"]) {
      expect((await get(path)).status, path).toBe(401);
    }
    const cookie = await pairPhone();
    const run = await desktopRun("read_acct");

    const history = await getJson<{ runs: { id: string }[]; total: number; now: number }>("/m/api/history", cookie);
    expect(history.total).toBe(history.runs.length);
    expect(history.runs.map((item) => item.id)).toContain(run.id);
    expect(history.now).toBeGreaterThan(0);
    const detail = await getJson(`/m/api/history/${encodeURIComponent(run.id)}`, cookie);
    expect(detail).toMatchObject({ ok: true, run: { id: run.id, account: "read_acct" } });
    expect(detail.settings).toEqual(expect.any(Array));
    expect(detail.log).toEqual(expect.any(Array));
    expect((await get("/m/api/history/nope", cookie)).status).toBe(404);

    const settings = await getJson<{ settings: object; offline: object }>("/m/api/settings", cookie);
    expect(Object.keys(settings.settings).sort()).toEqual(["concurrency", "cookies", "defaultMedia", "historyRetention", "removeEmptyAccounts", "saveCaptions", "schedule", "storyUpdates"]);
    // Older phone apps refuse the whole answer without these.
    expect(settings.offline).toMatchObject({ enabled: false, quality: "high", phoneBudgetMB: 2000, pcCacheMB: expect.any(Number), onlyWhenPluggedIn: true });

    await mkdir(join(box.media, "read_acct"), { recursive: true });
    expect(await getJson("/m/api/account?account=read_acct", cookie)).toEqual({ ok: true, account: "read_acct", paused: false });
    expect((await get("/m/api/account?account=missing_acct", cookie)).status).toBe(404);
    expect((await get("/m/api/account?account=..", cookie)).status).toBe(400);

    // Without a name, the phone's list: every account that has been downloaded.
    await put(box.media, "read_acct/archive.sqlite3", "");
    const all = await getJson<{ accounts: { folder: string }[]; check: unknown }>("/m/api/account", cookie);
    // Beside the accounts, the PC's Check for updates for the phone's Updates screen.
    expect(all.check).toEqual({ status: "idle" });
    // The run started above may or may not be over by now.
    const listed = { folder: "read_acct", upToDate: expect.any(Boolean), lastRunFailed: false, lastRunAt: expect.any(String), paused: false };
    expect(all.accounts.find((entry) => entry.folder === "read_acct")).toEqual(listed);
    expect(upstreamHits).toBe(0);
  });
});

describe("favorites from a phone", () => {
  const favorite = (cookie: string, body: unknown, headers: Record<string, string> = {}) =>
    send("/m/api/favorites", body, cookie, headers);
  const favorites = async () => (await peekAccountMarks("fav_acct")).favorites;

  it("is read-only until the PC allows this phone, and then writes only valid favorites", async () => {
    await mkdir(join(box.media, "fav_acct"), { recursive: true });
    const good = { account: "fav_acct", keys: ["1800000001"], on: true };
    expect((await get("/m/api/favorites")).status).toBe(401);
    expect((await favorite("", good)).status).toBe(401);

    const cookie = await pairPhone();
    const access = () => getJson("/m/api/favorites", cookie);
    expect(await access()).toEqual({ ok: true, canFavorite: false });
    expect((await favorite(cookie, good)).status).toBe(403);
    expect(await favorites()).toEqual([]);

    expect(await setDevicePermission(listDevices()[0]!.id, "canFavorite", true)).toBe(true);
    expect(await access()).toEqual({ ok: true, canFavorite: true });
    expect((await favorite(cookie, good, { origin: "http://evil.example" })).status).toBe(403);
    for (const bad of [
      { ...good, account: ".." },
      { ...good, account: "src" },
      { ...good, keys: [] },
      { ...good, keys: ["../1"] },
      { ...good, on: "yes" },
      "not json",
    ]) {
      expect((await favorite(cookie, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await favorite(cookie, { ...good, account: "nobody" })).status).toBe(404);
    expect(await favorites()).toEqual([]);
    expect((await favorite(cookie, good)).status).toBe(200);
    expect(await favorites()).toEqual(["1800000001"]);
    expect((await favorite(cookie, { ...good, on: false })).status).toBe(200);
    expect(await favorites()).toEqual([]);
    expect(upstreamHits).toBe(0);
  });
});

describe("a phone that adds its own files", () => {
  const data = "a picture of my own";
  const part = (cookie: string, account: string, headers: Record<string, string> = {}, body: string | Uint8Array<ArrayBuffer> = data) =>
    fetch(url(`/m/api/own/file?${new URLSearchParams({ account, name: "me.jpg", size: String(body.length), modified: "1700000000000", upload: "a1".repeat(16), offset: "0" })}`), {
      method: "POST",
      headers: { ...TLS, cookie, "content-type": "application/octet-stream", ...headers },
      body,
    });

  it("makes a folder and fills it with that switch alone, and can't take back one it didn't make", async () => {
    const cookie = await pairPhone();
    expect((await part("", "own_phone")).status).toBe(401);
    expect((await act(cookie, { action: "own.create", folder: "own_phone" })).status).toBe(403);
    expect((await part(cookie, "own_phone")).status).toBe(403);
    await grant("canAddFiles");
    const made = await act(cookie, { action: "own.create", folder: "own_phone", linked: { site: "x", account: "@Own_Phone" } });
    expect([made.status, await made.json()]).toEqual([200, { ok: true, folder: "own_phone" }]);
    // Refused for the account, so the phone says it under that field; and for the folder.
    const twice = await act(cookie, { action: "own.create", folder: "own_other", linked: { site: "url", account: "https://x.com/own_phone" } });
    expect([twice.status, await twice.json()]).toEqual([409, { ok: false, field: "account", error: expect.stringContaining('"own_phone"') }]);
    expect(await (await act(cookie, { action: "own.create", folder: "own_phone" })).json()).toEqual({ ok: false, error: expect.stringContaining("already exists") });

    expect((await part(cookie, "own_phone", { origin: "http://evil.example" })).status).toBe(403);
    expect((await part(cookie, "own_phone", { "content-type": "text/plain" })).status).toBe(400);
    expect((await part(cookie, "own_phone", {}, new Uint8Array(OWN_PART_BYTES + 1)).catch(() => ({ status: 413 }))).status).toBe(413);
    const saved = await part(cookie, "own_phone");
    expect([saved.status, await saved.json()]).toEqual([200, { ok: true, done: true, added: true }]);
    expect(await readdir(join(box.media, "own_phone", "Image"))).toEqual(["me.jpg"]);
    expect((await part(cookie, "nowhere")).status).toBe(404);

    // One with a file in it stays, and so does an account's that a phone never made.
    expect((await act(cookie, { action: "own.discard", account: "own_phone" })).status).toBe(200);
    expect(await readdir(join(box.media, "own_phone", "Image"))).toEqual(["me.jpg"]);
    await putArchive(box.media, "empty_acct", []);
    expect((await act(cookie, { action: "own.discard", account: "empty_acct" })).status).toBe(409);
    expect(await readdir(join(box.media, "empty_acct"))).toEqual(["archive.sqlite3"]);
    expect((await act(cookie, { action: "own.create", folder: "own_empty" })).status).toBe(200);
    expect((await act(cookie, { action: "own.discard", account: "own_empty" })).status).toBe(200);
    expect(await readdir(box.media)).not.toContain("own_empty");
    // One that another phone made isn't its to take back either.
    expect((await act(cookie, { action: "own.create", folder: "own_first" })).status).toBe(200);
    const other = await pairPhone();
    for (const { id } of listDevices()) await setDevicePermission(id, "canAddFiles", true);
    expect((await act(other, { action: "own.discard", account: "own_first" })).status).toBe(409);
    expect(await readdir(join(box.media, "own_first"))).toEqual(["archive.sqlite3"]);
    expect((await act(cookie, { action: "own.discard", account: "own_first" })).status).toBe(200);
    expect(await readdir(box.media)).not.toContain("own_first");
    // It deletes, renames and downloads nothing.
    expect((await act(cookie, { action: "files.delete", account: "own_phone", paths: ["Image/me.jpg"] })).status).toBe(403);
    expect((await act(cookie, { action: "account.delete", account: "own_phone" })).status).toBe(403);
    expect(upstreamHits).toBe(0);
  });
});

describe("a phone that downloads by itself", () => {
  const data = "a picture";
  const query = new URLSearchParams({
    account: "phone_acct",
    path: "Image/1.jpg",
    size: String(data.length),
    mtime: "1700000000000",
    sha256: createHash("sha256").update(data).digest("hex"),
    offset: "0",
    entry: "twitter1800000000000000001_0_1",
  });
  const file = (cookie: string, headers: Record<string, string> = {}) =>
    fetch(url(`/m/api/phone/file?${query}`), {
      method: "POST",
      headers: { ...TLS, cookie, "content-type": "application/octet-stream", ...headers },
      body: data,
    });

  it("takes files only from a paired phone that may download, and tells it what each archive holds", async () => {
    {
      expect((await file("")).status).toBe(401);
      const cookie = await pairPhone();
      expect((await file(cookie)).status).toBe(403);
      expect((await send("/m/api/phone/lease", { site: "x", state: "going" }, cookie)).status).toBe(403);
      expect((await send("/m/api/phone/run", {}, cookie)).status).toBe(403);
      await grant("canDownload");
      expect((await file(cookie, { origin: "http://evil.example" })).status).toBe(403);
      expect((await file(cookie, { "content-type": "text/plain" })).status).toBe(400);
      const saved = await file(cookie);
      expect([saved.status, await saved.json()]).toEqual([200, { ok: true, done: true, result: "added" }]);
      expect(await readdir(join(box.media, "phone_acct", "Image"))).toEqual(["1.jpg"]);
    }

    {
      const cookie = await pairPhone(true);
      await file(cookie);
      const { accounts } = await getJson<{ accounts: { folder: string; stamp: string }[] }>("/m/api/phone/accounts", cookie);
      expect(accounts.find(({ folder }) => folder === "phone_acct")?.stamp).toMatch(/^[0-9a-f]{16}$/);
      expect(await (await get("/m/api/phone/archive?account=phone_acct", cookie)).text()).toBe("twitter1800000000000000001_0_1\n");
      expect((await get("/m/api/phone/archive?account=nobody", cookie)).status).toBe(404);
      expect((await get("/m/api/phone/accounts")).status).toBe(401);
    }
  });
});
