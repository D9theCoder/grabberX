import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { createPairingToken, resetPairingState } from "@/server/mobile/pairing";
import { listDevices, revokeAllDevices, setDeviceCanDownload, setDeviceCanFavorite, setDevicePermission } from "@/server/mobile/devices";
import { peekAccountMarks } from "@/server/gallery-state";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";

const runnerMock = vi.hoisted(() => ({
  mode: "lines" as "lines" | "tree",
  calls: [] as string[][],
}));

const fixture = fileURLToPath(new URL("../__fixtures__/fake-gallery-dl.mjs", import.meta.url));

// A test must never fill the real Recycle Bin: "recycling" here deletes the file and records the path.
const recycled = vi.hoisted(() => [] as string[]);
vi.mock("@/server/recycle", async () => {
  const { unlink } = await import("node:fs/promises");
  return {
    sendToRecycleBin: async (paths: readonly string[]) =>
      Promise.all(
        paths.map(async (path) => {
          recycled.push(path);
          return unlink(path).then(
            () => true,
            () => false,
          );
        }),
      ),
  };
});

vi.mock("@/server/runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/runner")>();
  return {
    ...actual,
    startProcess: (options: Parameters<typeof actual.startProcess>[0]) => {
      if (options.exe === "fake-gallery-dl.exe") {
        runnerMock.calls.push(options.argv);
        return actual.startProcess({
          ...options,
          exe: process.execPath,
          argv: [fixture, `--mode=${runnerMock.mode}`],
        });
      }
      return actual.startProcess(options);
    },
  };
});

let sandbox = "";
let mediaRoot = "";
let upstream: Server;
let gateway: GatewayHandle;
let upstreamHits = 0;

let hooksModule: typeof import("@/server/mobile/hooks");
let queueModule: typeof import("@/server/run-queue");
let storeModule: typeof import("@/server/store");

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-hooks-"));
  const bootHome = await mkdtemp(join(sandbox, "boot-home-"));
  mediaRoot = await mkdtemp(join(sandbox, "media-"));
  process.env.GATHER_HOME = bootHome;
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  process.env.GATHER_GALLERY_DL = "fake-gallery-dl.exe";
  // RunQueue executes markInterrupted on import, so GATHER_HOME must point into the sandbox first.
  [hooksModule, queueModule, storeModule] = await Promise.all([
    import("@/server/mobile/hooks"),
    import("@/server/run-queue"),
    import("@/server/store"),
  ]);
  await queueModule.runQueue.whenReady();
});

beforeEach(async () => {
  runnerMock.mode = "lines";
  runnerMock.calls = [];
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "home-"));
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  process.env.GATHER_GALLERY_DL = "fake-gallery-dl.exe";
  upstreamHits = 0;
  upstream = createServer((_req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<p>gallery</p>");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  gateway = await startGateway({
    port: 0,
    host: "127.0.0.1",
    upstreamPort: (upstream.address() as AddressInfo).port,
    ...hooksModule.createMobileHooks(),
  });
});

afterEach(async () => {
  await queueModule.runQueue.stopAll();
  resetPairingState();
  await revokeAllDevices();
  await gateway.close();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  delete process.env.GATHER_MEDIA_ROOT;
  delete process.env.GATHER_GALLERY_DL;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

const url = (path: string) => `http://127.0.0.1:${gateway.port}${path}`;
const JSON_HEADERS = {
  "content-type": "application/json",
  "user-agent": "Mozilla/5.0 (Linux; Android 15) Chrome/130.0.0.0 Mobile",
};
const pair = (token: unknown, headers: Record<string, string> = JSON_HEADERS) =>
  fetch(url("/m/api/pair"), { method: "POST", headers, body: JSON.stringify({ token }) });

async function pairPhone(canDownload = false): Promise<string> {
  const { token } = createPairingToken();
  const res = await pair(token);
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  if (canDownload) {
    const device = listDevices()[0]!;
    expect(await setDeviceCanDownload(device.id, true)).toBe(true);
  }
  return cookie;
}

describe("isSameSiteJsonPost", () => {
  it("requires a JSON content type", () => {
    expect(hooksModule.isSameSiteJsonPost({ "content-type": "text/plain" })).toBe(false);
    expect(hooksModule.isSameSiteJsonPost({ "content-type": "application/x-www-form-urlencoded" })).toBe(false);
    expect(hooksModule.isSameSiteJsonPost({})).toBe(false);
    expect(hooksModule.isSameSiteJsonPost({ "content-type": "application/json" })).toBe(true);
  });
  it("requires an Origin that matches the Host when one is sent", () => {
    expect(
      hooksModule.isSameSiteJsonPost({
        "content-type": "application/json",
        origin: "http://192.168.1.5:3211",
        host: "192.168.1.5:3211",
      }),
    ).toBe(true);
    expect(
      hooksModule.isSameSiteJsonPost({
        "content-type": "application/json",
        origin: "http://evil.example",
        host: "192.168.1.5:3211",
      }),
    ).toBe(false);
    expect(
      hooksModule.isSameSiteJsonPost({
        "content-type": "application/json",
        origin: "null",
        host: "192.168.1.5:3211",
      }),
    ).toBe(false);
  });
});

describe("pairing over HTTP", () => {
  it("trades a fresh code for an HttpOnly, SameSite=Lax session that opens the gallery", async () => {
    const { token } = createPairingToken();
    const res = await pair(token);
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^gather_m=[A-Za-z0-9_-]{40,}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+$/);
    expect(cookie).not.toContain("Secure");
    expect(listDevices()).toHaveLength(1);

    const page = await fetch(url("/api/media?account=a&path=b.jpg"), { headers: { cookie: cookie.split(";")[0]! } });
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<p>gallery</p>");
  });

  it("spends the code: the second try fails", async () => {
    const { token } = createPairingToken();
    expect((await pair(token)).status).toBe(200);
    const again = await pair(token);
    expect(again.status).toBe(401);
    expect(again.headers.get("set-cookie")).toBeNull();
    expect(listDevices()).toHaveLength(1);
  });

  it("gives a wrong code the same answer as a used one", async () => {
    const res = await pair("a".repeat(26));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/didn't work/);
  });

  it("refuses a form post and a cross-origin post", async () => {
    const { token } = createPairingToken();
    const form = await fetch(url("/m/api/pair"), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `token=${token}`,
    });
    expect(form.status).toBe(400);
    const cross = await pair(token, { ...JSON_HEADERS, origin: "http://evil.example" });
    expect(cross.status).toBe(400);
    expect(listDevices()).toHaveLength(0);
    // The code survives both refusals.
    expect((await pair(token)).status).toBe(200);
  });

  it("refuses bad JSON and an oversized body", async () => {
    const bad = await fetch(url("/m/api/pair"), { method: "POST", headers: JSON_HEADERS, body: "{nope" });
    expect(bad.status).toBe(400);
    const big = await fetch(url("/m/api/pair"), {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ token: "a".repeat(5000) }),
    }).catch(() => null);
    expect(big === null || big.status === 413).toBe(true);
  });

  it("rate limits repeated wrong codes", async () => {
    for (let i = 0; i < 5; i += 1) expect((await pair("a".repeat(26))).status).toBe(401);
    const { token } = createPairingToken();
    const blocked = await pair(token);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("logs a phone out and clears the cookie", async () => {
    const { token } = createPairingToken();
    const paired = await pair(token);
    const cookie = (paired.headers.get("set-cookie") ?? "").split(";")[0]!;
    const out = await fetch(url("/m/api/logout"), { method: "POST", headers: { ...JSON_HEADERS, cookie }, body: "{}" });
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(listDevices()).toHaveLength(0);
    const page = await fetch(url("/api/media?account=a&path=b.jpg"), { headers: { cookie } });
    expect(page.status).toBe(401);
    expect(upstreamHits).toBe(0);
  });
});

describe("remote downloads via mobile hooks", () => {
  it("enforces session, Origin, and per-device canDownload permission", async () => {
    const cookie = await pairPhone(false);

    // No session -> 401
    expect((await fetch(url("/m/api/downloads"))).status).toBe(401);
    expect(
      (
        await fetch(url("/m/api/downloads"), {
          method: "POST",
          headers: JSON_HEADERS,
          body: JSON.stringify({ mode: "account", account: "alice", kind: "both" }),
        })
      ).status,
    ).toBe(401);

    // Status GET works with session even when canDownload is false
    const statusRes = await fetch(url("/m/api/downloads"), { headers: { cookie } });
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.canDownload).toBe(false);

    // Device without flag -> 403
    const forbidden = await fetch(url("/m/api/downloads"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({ mode: "account", account: "alice", kind: "both" }),
    });
    expect(forbidden.status).toBe(403);

    // Enable permission, then check bad Origin -> 403
    await setDeviceCanDownload(listDevices()[0]!.id, true);
    const badOrigin = await fetch(url("/m/api/downloads"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie, origin: "http://evil.example" },
      body: JSON.stringify({ mode: "account", account: "alice", kind: "both" }),
    });
    expect(badOrigin.status).toBe(403);
    expect(runnerMock.calls).toHaveLength(0);
  });

  it("rejects invalid handles, reserved folder names, and invalid post URLs with 400", async () => {
    const cookie = await pairPhone(true);
    const post = (body: unknown, contentType = "application/json") =>
      fetch(url("/m/api/downloads"), {
        method: "POST",
        headers: { ...JSON_HEADERS, "content-type": contentType, cookie },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });

    expect((await post({ mode: "account", account: "alice", kind: "both" }, "text/plain")).status).toBe(400);
    expect((await post("{bad json")).status).toBe(400);

    for (const badBody of [
      { mode: "account", account: "bad-handle", kind: "both" },
      { mode: "account", account: "a".repeat(16), kind: "both" },
      { mode: "account", account: "src", kind: "both" },
      { mode: "account", account: "docs", kind: "image" },
      { mode: "account", account: "con", kind: "video" },
      { mode: "account", account: "alice", kind: "all" },
      { mode: "account", account: "alice", kind: "both", extra: 1 },
      { mode: "post", url: "https://evil.com/alice/status/123" },
      { mode: "post", url: "https://x.com/i/status/123" },
      { mode: "post", url: "https://x.com/src/status/123" },
      { mode: "post", url: "https://x.com/alice/status/abc" },
      { mode: "post", url: "https://x.com/alice/media" },
    ]) {
      const res = await post(badBody);
      expect(res.status, JSON.stringify(badBody)).toBe(400);
    }
    expect(runnerMock.calls).toHaveLength(0);
  });

  it("enqueues whole-account image & video passes sequentially and exposes live status", async () => {
    const cookie = await pairPhone(true);
    const res = await fetch(url("/m/api/downloads"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({ mode: "account", account: "@alice_art", kind: "both" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.runId).toMatch(/_alice_art$/);

    const finished = await queueModule.runQueue.waitFor(data.runId);
    expect(finished?.status).toBe("done");
    expect(finished?.remote).toBe(true);
    const stepCalls = runnerMock.calls.filter((argv) => !argv.includes("-j"));
    expect(stepCalls).toHaveLength(2);
    expect(stepCalls[0]).toContain("twitter.videos=false");
    expect(stepCalls[0]!.at(-1)).toBe("https://x.com/alice_art/media");
    expect(stepCalls[1]).toContain("twitter.videos=true");
    expect(stepCalls[1]!.at(-1)).toBe("https://x.com/alice_art/media");

    const statusRes = await fetch(url("/m/api/downloads"), { headers: { cookie } });
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.canDownload).toBe(true);
    const listed = statusJson.runs.find((entry: { id: string }) => entry.id === data.runId);
    expect(listed).toMatchObject({
      id: data.runId,
      account: "alice_art",
      status: "done",
      remote: true,
      counts: { saved: 4, skipped: 2, failed: 0 },
    });
    // Must not expose desktop paths or argv in mobile status.
    expect(JSON.stringify(listed)).not.toContain("galleryDlPath");
    expect(JSON.stringify(listed)).not.toContain("--cookies-from-browser");
  });

  it("enqueues single-post downloads with rebuilt canonical URL into <handle>/Image and <handle>/Video", async () => {
    const cookie = await pairPhone(true);
    const res = await fetch(url("/m/api/downloads"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({
        mode: "post",
        url: "https://mobile.twitter.com/alice_art/status/1834220145123456789?s=20&t=xyz",
      }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    const finished = await queueModule.runQueue.waitFor(data.runId);
    expect(finished?.status).toBe("done");
    expect(finished?.spec.postId).toBe("1834220145123456789");
    expect(runnerMock.calls).toHaveLength(2);
    expect(runnerMock.calls[0]).toContain('directory=["alice_art","Image"]');
    expect(runnerMock.calls[0]).toContain(`${mediaRoot}/alice_art/archive.sqlite3`);
    expect(runnerMock.calls[0]!.at(-1)).toBe("https://x.com/alice_art/status/1834220145123456789");
    expect(runnerMock.calls[1]).toContain('directory=["alice_art","Video"]');
    expect(runnerMock.calls[1]).toContain(`${mediaRoot}/alice_art/archive.sqlite3`);
    expect(runnerMock.calls[1]!.at(-1)).toBe("https://x.com/alice_art/status/1834220145123456789");
  });

  it("accepts the full desktop run form for every site and checks it like the desktop does", async () => {
    const cookie = await pairPhone(true);
    const start = (body: unknown) =>
      fetch(url("/m/api/downloads"), {
        method: "POST",
        headers: { ...JSON_HEADERS, cookie },
        body: JSON.stringify(body),
      });
    const desktopSpec = {
      site: "instagram",
      account: "https://www.instagram.com/some.artist/",
      media: "images",
      layout: { kind: "byTypeYear" },
      simulate: false,
      advanced: { ...DEFAULT_ADVANCED, cookies: { browser: "firefox" } },
    };

    const res = await start({ mode: "run", spec: desktopSpec });
    expect(res.status).toBe(200);
    const data = await res.json();
    const finished = await queueModule.runQueue.waitFor(data.runId);
    expect(finished?.remote).toBe(true);
    expect(finished?.spec).toMatchObject({ site: "instagram", account: "some.artist", layout: { kind: "byType" } });
    const steps = runnerMock.calls.filter((argv) => !argv.includes("-j"));
    expect(steps.at(-1)!.at(-1)).toBe("https://www.instagram.com/some.artist/");

    for (const bad of [
      { ...desktopSpec, site: "myspace" },
      { ...desktopSpec, account: "https://x.com/not_instagram" },
      { ...desktopSpec, folder: "src" },
      { ...desktopSpec, site: "url", account: "ftp://example.com/" },
      { ...desktopSpec, postId: "123" },
    ]) {
      expect((await start({ mode: "run", spec: bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("decides the folder layout on the PC, ignoring the phone's", async () => {
    const cookie = await pairPhone(true);
    const start = async (body: unknown) => {
      const res = await fetch(url("/m/api/downloads"), {
        method: "POST",
        headers: { ...JSON_HEADERS, cookie },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return queueModule.runQueue.waitFor((await res.json()).runId);
    };
    await mkdir(join(mediaRoot, "phone_flat"), { recursive: true });
    await writeFile(join(mediaRoot, "phone_flat", "1_1.jpg"), "x");
    const phoneSpec = {
      site: "x",
      account: "phone_flat",
      media: "images",
      layout: { kind: "byMonth" },
      simulate: false,
      advanced: { ...DEFAULT_ADVANCED, cookies: { browser: "firefox" } },
    };

    const run = await start({ mode: "run", spec: phoneSpec });
    expect(run?.spec.layout).toEqual({ kind: "flat" });
    expect(runnerMock.calls.some((argv) => argv.includes('directory=["phone_flat"]'))).toBe(true);

    const post = await start({ mode: "post", url: "https://x.com/phone_flat/status/1834220145123456789" });
    expect(post?.spec.layout).toEqual({ kind: "flat" });
  });

  it("queues a named-site account and an Other URL link from the share sheet", async () => {
    const cookie = await pairPhone(true);
    const start = (body: unknown) =>
      fetch(url("/m/api/downloads"), {
        method: "POST",
        headers: { ...JSON_HEADERS, cookie },
        body: JSON.stringify(body),
      });

    const account = await (await start({ mode: "account", site: "reddit", account: "someone", kind: "image" })).json();
    expect((await queueModule.runQueue.waitFor(account.runId))?.spec).toMatchObject({ site: "reddit", account: "someone" });

    const link = await (await start({ mode: "link", url: "https://example.com/gallery/42", kind: "both" })).json();
    const linkRun = await queueModule.runQueue.waitFor(link.runId);
    expect(linkRun?.spec).toMatchObject({ site: "url", account: "https://example.com/gallery/42", media: "all" });

    expect((await start({ mode: "link", url: "javascript:alert(1)", kind: "both" })).status).toBe(400);
    expect((await start({ mode: "account", site: "url", account: "https://example.com/", kind: "both" })).status).toBe(400);
  });

  it("answers the account hint for a paired phone, even without download permission", async () => {
    expect((await fetch(url("/m/api/downloads/hint?site=x&account=alice"))).status).toBe(401);
    const cookie = await pairPhone(false);
    const hint = await fetch(url("/m/api/downloads/hint?site=x&account=new_person"), { headers: { cookie } });
    expect(hint.status).toBe(200);
    expect((await hint.json()).hint).toMatchObject({ kind: "new", folder: "new_person" });
    const reserved = await fetch(url("/m/api/downloads/hint?site=x&account=alice&folder=src"), { headers: { cookie } });
    expect((await reserved.json()).hint).toMatchObject({ kind: "reserved" });
    const junk = await fetch(url("/m/api/downloads/hint?site=nope&account=alice"), { headers: { cookie } });
    expect((await junk.json()).hint).toEqual({ kind: "empty" });
  });

  // Starts and kills real process trees, which takes longer than the default on a busy machine.
  it("stops only phone-started runs via taskkill + .part cleanup, and refuses desktop runs", { timeout: 20_000 }, async () => {
    const cookie = await pairPhone(true);
    runnerMock.mode = "tree";

    // Enqueue a desktop run (remote not set) and verify the phone gets 403 trying to stop it.
    const desktopRun = await queueModule.runQueue.enqueue({
      site: "x",
      account: "desktop_acct",
      media: "images",
      layout: { kind: "byType" },
      simulate: false,
      advanced: { ...DEFAULT_ADVANCED },
    });
    const denyStop = await fetch(url("/m/api/downloads/stop"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({ runId: desktopRun.id }),
    });
    expect(denyStop.status).toBe(403);
    await queueModule.runQueue.stop(desktopRun.id);

    // Now start a remote run with a .part file in its folder and stop it from the phone.
    const accountDir = join(mediaRoot, "remote_stop", "Image");
    await mkdir(accountDir, { recursive: true });
    await writeFile(join(accountDir, "1834220145_1.jpg.part"), "partial");

    const startRes = await fetch(url("/m/api/downloads"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({ mode: "account", account: "remote_stop", kind: "image" }),
    });
    expect(startRes.status).toBe(200);
    const { runId } = (await startRes.json()) as { runId: string };

    // Wait briefly so the fake tree spawns before stopping.
    await new Promise((resolve) => setTimeout(resolve, 150));

    const stopRes = await fetch(url("/m/api/downloads/stop"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({ runId }),
    });
    expect(stopRes.status).toBe(200);

    const stoppedRun = await storeModule.getRun(runId);
    expect(stoppedRun?.status).toBe("stopped");
    expect(await readdir(accountDir)).toEqual([]);
  });
});

describe("phone actions on runs and history", () => {
  const act = (cookie: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url("/m/api/act"), { method: "POST", headers: { ...JSON_HEADERS, cookie, ...headers }, body: JSON.stringify(body) });
  const desktopRun = (account: string) =>
    queueModule.runQueue.enqueue({
      site: "x",
      account,
      media: "images",
      layout: { kind: "byType" },
      simulate: false,
      advanced: { ...DEFAULT_ADVANCED },
    });

  it("reports the phone's switches and refuses each action until its switch is on", { timeout: 20_000 }, async () => {
    expect((await fetch(url("/m/api/access"))).status).toBe(401);
    const cookie = await pairPhone();
    const access = async () => ((await (await fetch(url("/m/api/access"), { headers: { cookie } })).json()) as { access: unknown }).access;
    expect(await access()).toEqual({
      canDownload: false,
      canFavorite: false,
      canManageRuns: false,
      canManageFiles: false,
      canChangeSettings: false,
    });

    runnerMock.mode = "tree";
    const run = await desktopRun("act_acct");
    expect((await act("", { action: "runs.stopAll" })).status).toBe(401);
    expect((await act(cookie, { action: "runs.stopAll" }, { origin: "http://evil.example" })).status).toBe(403);
    expect((await act(cookie, { action: "nope" })).status).toBe(400);
    expect((await act(cookie, { action: "run.stop", runId: run.id, extra: 1 })).status).toBe(400);
    const refused = await act(cookie, { action: "run.stop", runId: run.id });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toContain("Can manage runs and history");
    expect((await act(cookie, { action: "run.again", runId: run.id })).status).toBe(403);

    // "Can start downloads" alone still may not stop a run the desktop started.
    await setDeviceCanDownload(listDevices()[0]!.id, true);
    expect((await act(cookie, { action: "run.stop", runId: run.id })).status).toBe(403);

    await setDevicePermission(listDevices()[0]!.id, "canManageRuns", true);
    expect(await access()).toMatchObject({ canDownload: true, canFavorite: false, canManageRuns: true, canManageFiles: false });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect((await act(cookie, { action: "run.stop", runId: run.id })).status).toBe(200);
    await expect.poll(async () => (await storeModule.getRun(run.id))?.status).toBe("stopped");

    const again = await act(cookie, { action: "run.again", runId: run.id });
    expect(again.status).toBe(200);
    const { runId: againId } = (await again.json()) as { runId: string };
    expect(queueModule.runQueue.get(againId)?.remote).toBe(true);
    expect((await act(cookie, { action: "runs.stopAll" })).status).toBe(200);
    await expect.poll(async () => (await storeModule.getRun(againId))?.status).toBe("stopped");

    expect((await act(cookie, { action: "run.delete", runId: run.id })).status).toBe(200);
    expect(await storeModule.getRun(run.id)).toBeUndefined();
    const cleared = await act(cookie, { action: "runs.clearHistory" });
    expect(cleared.status).toBe(200);
    expect(await storeModule.getRun(againId)).toBeUndefined();
    expect(upstreamHits).toBe(0);
  });
});

describe("phone actions on files, accounts and settings", () => {
  const act = (cookie: string, body: unknown) =>
    fetch(url("/m/api/act"), { method: "POST", headers: { ...JSON_HEADERS, cookie }, body: JSON.stringify(body) });

  it("lists and plays the processed videos for a paired phone, and deletes them only with \"Can change settings\"", async () => {
    const key = `${"a".repeat(40)}-60000`;
    const dir = join(process.env.GATHER_HOME!, "smooth-cache");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${key}.mp4`), "0123456789");
    const now = Date.now();
    const meta = { account: "smooth_acct", path: "Video/1_1.mp4", version: "v", base: "a".repeat(40), fps: 60, madeWith: "open-svpflow Balanced, 60 fps", createdAt: now, watchedAt: now };
    await writeFile(join(dir, `${key}.json`), JSON.stringify(meta));

    expect((await fetch(url("/m/api/smooth"))).status).toBe(401);
    expect((await fetch(url(`/m/api/smooth/file?key=${key}`))).status).toBe(401);
    const cookie = await pairPhone();
    const get = (path: string, headers: Record<string, string> = {}) => fetch(url(path), { headers: { cookie, ...headers } });
    const listed = async () => ((await (await get("/m/api/smooth")).json()) as { library: { items: { id: string; bytes: number }[] } }).library.items;

    expect(await listed()).toEqual([expect.objectContaining({ id: key, bytes: 10, state: "saved" })]);
    const part = await get(`/m/api/smooth/file?key=${key}`, { range: "bytes=2-5" });
    expect([part.status, part.headers.get("content-type"), await part.text()]).toEqual([206, "video/mp4", "2345"]);
    expect((await get("/m/api/smooth/file?key=..%2Fsettings")).status).toBe(400);
    expect((await get(`/m/api/smooth/file?key=${"b".repeat(40)}-60000`)).status).toBe(404);

    expect((await act(cookie, { action: "smooth.delete", id: key })).status).toBe(403);
    expect((await act(cookie, { action: "smooth.clear" })).status).toBe(403);
    await setDevicePermission(listDevices()[0]!.id, "canChangeSettings", true);
    expect((await act(cookie, { action: "smooth.delete", id: "../settings" })).status).toBe(400);
    expect((await act(cookie, { action: "smooth.stop", id: key })).status).toBe(200);
    expect(await listed()).toHaveLength(1);
    expect((await act(cookie, { action: "smooth.delete", id: key })).status).toBe(200);
    expect(await listed()).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
    expect(upstreamHits).toBe(0);
  });

  it("shows and changes Google Drive sync only with \"Can change settings\", and never its credentials", async () => {
    const { saveDriveCredentials } = await import("@/server/drive/auth");
    const { stopDriveEngine } = await import("@/server/drive/engine");
    await saveDriveCredentials({ clientId: "phone-test.apps.googleusercontent.com", clientSecret: "phone-secret" });
    const cookie = await pairPhone();
    const read = async () => ((await (await fetch(url("/m/api/settings"), { headers: { cookie } })).json()) as { drive: unknown }).drive;
    const enable = { action: "drive.save", patch: { enabled: true } };
    try {
      expect(await read()).toMatchObject({ enabled: false, signedIn: false, accounts: [] });
      expect((await act(cookie, enable)).status).toBe(403);
      expect((await act(cookie, { action: "drive.sync" })).status).toBe(403);
      expect((await act(cookie, { action: "drive.clearCache" })).status).toBe(403);

      await setDevicePermission(listDevices()[0]!.id, "canChangeSettings", true);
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

  it("recycles files only with \"Can delete and rename\", and never outside the account", async () => {
    const dir = join(mediaRoot, "files_acct", "Image");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "1800000001_1.png"), "a");
    await writeFile(join(dir, "1800000002_1.png"), "b");
    const cookie = await pairPhone();
    const remove = { action: "files.delete", account: "files_acct", paths: ["Image/1800000001_1.png"] };
    expect((await act(cookie, remove)).status).toBe(403);
    expect(recycled).toEqual([]);

    await setDevicePermission(listDevices()[0]!.id, "canManageFiles", true);
    const result = await act(cookie, { ...remove, paths: ["Image/1800000001_1.png", "../files_acct/Image/1800000002_1.png", "Image/nope.png"] });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      ok: true,
      // A path that is already gone counts as deleted, so the phone drops it from its list.
      deleted: ["Image/nope.png", "Image/1800000001_1.png"],
      failed: ["../files_acct/Image/1800000002_1.png"],
    });
    expect(await readdir(dir)).toEqual(["1800000002_1.png"]);
    expect(recycled).toHaveLength(1);
  });

  it("renames a folder with \"Can delete and rename\" and saves only the settings a phone may change", async () => {
    await mkdir(join(mediaRoot, "rename_me", "Image"), { recursive: true });
    const cookie = await pairPhone();
    expect((await act(cookie, { action: "account.rename", account: "rename_me", to: "renamed" })).status).toBe(403);
    expect((await act(cookie, { action: "settings.save", patch: { concurrency: 2 } })).status).toBe(403);

    const id = listDevices()[0]!.id;
    await setDevicePermission(id, "canManageFiles", true);
    const renamed = await act(cookie, { action: "account.rename", account: "rename_me", to: "renamed" });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ ok: true, folder: "renamed" });
    expect(await readdir(mediaRoot)).toContain("renamed");
    await mkdir(join(mediaRoot, "other_acct"), { recursive: true });
    for (const to of ["../escape", "a/b", "a\b", "src", ".gather", "node_modules", "other_acct", "..", "con"]) {
      const refused = await act(cookie, { action: "account.rename", account: "renamed", to });
      expect([400, 409], `${to} answered ${refused.status}`).toContain(refused.status);
    }
    expect((await readdir(mediaRoot)).sort()).toEqual(expect.arrayContaining(["other_acct", "renamed"]));
    expect(await readdir(join(mediaRoot, ".."))).not.toContain("escape");

    await setDevicePermission(id, "canChangeSettings", true);
    // A program or folder on the PC is never a phone's to choose, even with the switch on.
    for (const patch of [{ galleryDlPath: "C:/evil.exe" }, { mediaRoot: "C:/" }, { closeToTray: false }]) {
      expect((await act(cookie, { action: "settings.save", patch })).status, JSON.stringify(patch)).toBe(400);
    }
    const tooMany = await act(cookie, { action: "settings.save", patch: { concurrency: 9 } });
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as { error: string }).error).toMatch(/three/);
    expect((await act(cookie, { action: "settings.save", patch: { concurrency: 2, historyRetention: 50 } })).status).toBe(200);
    expect(await storeModule.getSettings()).toMatchObject({ concurrency: 2, historyRetention: 50 });
    expect((await act(cookie, { action: "account.pause", account: "renamed", paused: true })).status).toBe(200);
    expect((await storeModule.getSettings()).pausedAccounts).toEqual(["renamed"]);
    expect((await act(cookie, { action: "offline.save", patch: { phoneBudgetMB: 4000 } })).status).toBe(200);
    expect((await act(cookie, { action: "offline.save", patch: { phoneBudgetMB: 10 } })).status).toBe(400);
    expect(upstreamHits).toBe(0);
  });
});

describe("reads a phone's screens ask for", () => {
  it("serves history, one run, settings and an account only to a paired phone", async () => {
    for (const path of ["/m/api/history", "/m/api/history/nope", "/m/api/settings", "/m/api/account?account=a"]) {
      expect((await fetch(url(path))).status, path).toBe(401);
    }
    const cookie = await pairPhone();
    const get = (path: string) => fetch(url(path), { headers: { cookie } });

    const run = await queueModule.runQueue.enqueue({
      site: "x",
      account: "read_acct",
      media: "images",
      layout: { kind: "byType" },
      simulate: false,
      advanced: { ...DEFAULT_ADVANCED },
    });
    const history = (await (await get("/m/api/history")).json()) as { runs: { id: string }[]; total: number; now: number };
    expect(history.total).toBe(history.runs.length);
    expect(history.runs.map((item) => item.id)).toContain(run.id);
    expect(history.now).toBeGreaterThan(0);

    const detail = (await (await get(`/m/api/history/${encodeURIComponent(run.id)}`)).json()) as Record<string, unknown>;
    expect(detail).toMatchObject({ ok: true, run: { id: run.id, account: "read_acct" } });
    expect(detail.settings).toEqual(expect.any(Array));
    expect(detail.log).toEqual(expect.any(Array));
    expect((await get("/m/api/history/nope")).status).toBe(404);

    const settings = (await (await get("/m/api/settings")).json()) as { settings: object; offline: object };
    expect(Object.keys(settings.settings).sort()).toEqual(["concurrency", "cookies", "defaultMedia", "historyRetention", "schedule"]);
    expect(Object.keys(settings.offline).sort()).toEqual(["enabled", "gpuAllVideos", "onlyWhenPluggedIn", "pcCacheMB", "phoneBudgetMB", "quality"]);

    await mkdir(join(mediaRoot, "read_acct"), { recursive: true });
    expect(await (await get("/m/api/account?account=read_acct")).json()).toEqual({ ok: true, account: "read_acct", paused: false });
    expect((await get("/m/api/account?account=missing_acct")).status).toBe(404);
    expect((await get("/m/api/account?account=..")).status).toBe(400);

    // Without a name, the phone's list: every account that has been downloaded.
    await writeFile(join(mediaRoot, "read_acct", "archive.sqlite3"), "");
    const all = (await (await get("/m/api/account")).json()) as { accounts: { folder: string }[] };
    expect(all.accounts.find((account) => account.folder === "read_acct")).toEqual({
      folder: "read_acct",
      upToDate: false,
      lastRunFailed: false,
      lastRunAt: expect.any(String),
      paused: false,
    });
    expect(upstreamHits).toBe(0);
  });
});

describe("favorites from a phone", () => {
  const send = (cookie: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url("/m/api/favorites"), {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const favorites = async () => (await peekAccountMarks("fav_acct")).favorites;

  it("is read-only until the PC allows this phone, and then writes only valid favorites", async () => {
    await mkdir(join(mediaRoot, "fav_acct"), { recursive: true });
    const good = { account: "fav_acct", keys: ["1800000001"], on: true };

    expect((await fetch(url("/m/api/favorites"))).status).toBe(401);
    expect((await send("", good)).status).toBe(401);

    const cookie = await pairPhone();
    const access = async () => (await fetch(url("/m/api/favorites"), { headers: { cookie } })).json();
    expect(await access()).toEqual({ ok: true, canFavorite: false });
    expect((await send(cookie, good)).status).toBe(403);
    expect(await favorites()).toEqual([]);

    expect(await setDeviceCanFavorite(listDevices()[0]!.id, true)).toBe(true);
    expect(await access()).toEqual({ ok: true, canFavorite: true });
    expect((await send(cookie, good, { origin: "http://evil.example" })).status).toBe(403);
    for (const bad of [
      { account: "..", keys: ["1"], on: true },
      { account: "src", keys: ["1"], on: true },
      { account: "fav_acct", keys: [], on: true },
      { account: "fav_acct", keys: ["../1"], on: true },
      { account: "fav_acct", keys: ["1"], on: "yes" },
      "not json",
    ]) {
      expect((await send(cookie, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await send(cookie, { account: "nobody", keys: ["1"], on: true })).status).toBe(404);
    expect(await favorites()).toEqual([]);

    expect((await send(cookie, good)).status).toBe(200);
    expect(await favorites()).toEqual(["1800000001"]);
    expect((await send(cookie, { ...good, on: false })).status).toBe(200);
    expect(await favorites()).toEqual([]);
    expect(upstreamHits).toBe(0);
  });
});
