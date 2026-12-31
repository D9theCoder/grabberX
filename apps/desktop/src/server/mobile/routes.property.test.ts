import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { PHONE_ACTION_PERMISSION, phoneActionSchema } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import { createDevice, DEVICE_PERMISSIONS, revokeAllDevices, setDevicePermission } from "@/server/mobile/devices";
import type { DevicePermission } from "@/server/mobile/devices";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { fileSandbox, listen, put } from "@/test/kit";

const box = fileSandbox();
let gateway: GatewayHandle;
let upstream: Awaited<ReturnType<typeof listen>>;
let reached = 0;

beforeAll(async () => {
  process.env.GATHER_GALLERY_DL = "no-gallery-dl.exe";
  const [{ createMobileHooks }, { runQueue }, { saveSettings }] = await Promise.all([import("@/server/mobile/hooks"), import("@/server/run-queue"), import("@/server/store")]);
  await runQueue.whenReady();
  await saveSettings({ mediaRoot: box.media });
  await put(box.media, "alice/Image/1_1.jpg", "a picture");
  upstream = await listen((_req, res) => {
    reached += 1;
    res.end("the app");
  });
  gateway = await startGateway({ port: 0, host: "127.0.0.1", upstreamPort: upstream.port, ...createMobileHooks() });
});
afterAll(async () => {
  await gateway.close();
  await upstream.close();
});

const runId = "2026-11-11T09-00-00_alice";
const FIELDS: { [Name in PhoneAction["action"]]: Omit<Extract<PhoneAction, { action: Name }>, "action"> } = {
  "run.stop": { runId },
  "run.again": { runId },
  "run.delete": { runId },
  "runs.retryFailed": {},
  "runs.stopAll": {},
  "runs.clearQueue": {},
  "runs.clearHistory": {},
  "accounts.take": { accounts: ["alice"], take: { media: "images" } },
  "account.update": { account: "alice" },
  "accounts.update": {},
  "account.rename": { account: "alice", to: "bob" },
  "account.set": { account: "alice", linked: { site: "x", account: "bob" } },
  "account.split": { account: "alice" },
  "account.delete": { account: "alice" },
  "account.restore": { account: "alice" },
  "account.pause": { account: "alice", paused: true },
  "own.create": { folder: "holiday" },
  "own.discard": { account: "alice" },
  "own.drop": { account: "alice", upload: "a".repeat(32) },
  "updates.check": {},
  "updates.recheck": {},
  "updates.stopCheck": {},
  "files.delete": { account: "alice", paths: ["Image/1_1.jpg"] },
  "files.restore": { account: "alice", paths: ["Image/1_1.jpg"] },
  "settings.save": { patch: { concurrency: 2 } },
  "offline.save": { patch: {} },
  "offline.retry": {},
  "drive.save": { patch: { enabled: true } },
  "drive.sync": {},
  "drive.clearCache": {},
  "smooth.stop": { id: `${"a".repeat(40)}-60000` },
  "smooth.delete": { id: `${"a".repeat(40)}-60000` },
  "smooth.clear": {},
  "storage.clear": { id: "thumbs" },
  "storage.limit": { id: "thumbs", limitMB: 512 },
  "drive.removals": {},
  "duplicates.scan": {},
  "captions.get": {},
  "captions.stop": {},
  "posts.seen": { seen: [{ account: "alice", keys: ["1"], at: 1 }] },
  "posts.allSeen": {},
  "posts.undoAllSeen": { at: 1 },
};
interface Write {
  path: string;
  body: object;
  needs: readonly DevicePermission[];
  type?: string;
}
/** Everything a phone can ask the PC to change, with the switches of which it needs one. */
const WRITES: Write[] = [
  ...Object.entries(FIELDS).map(([action, fields]): Write => {
    const needed = PHONE_ACTION_PERMISSION[action as PhoneAction["action"]];
    // A phone that may start downloads may stop its own.
    return { path: "/m/api/act", body: { action, ...fields }, needs: action === "run.stop" ? [needed, "canDownload"] : [needed] };
  }),
  { path: "/m/api/downloads", body: { mode: "account", account: "alice", kind: "both" }, needs: ["canDownload"] },
  { path: "/m/api/downloads/stop", body: { runId }, needs: ["canDownload"] },
  { path: "/m/api/favorites", body: { account: "alice", keys: ["1"], on: true }, needs: ["canFavorite"] },
  { path: "/m/api/drive/access", body: { key: "x" }, needs: ["canUseDrive"] },
  { path: "/m/api/phone/lease", body: { site: "x", state: "going" }, needs: ["canDownload"] },
  { path: "/m/api/phone/run", body: {}, needs: ["canDownload"] },
  { path: "/m/api/phone/change", body: { id: "a".repeat(32), change: { action: "account.pause", account: "alice", paused: true } }, needs: ["canChangeSettings"] },
  { path: "/m/api/phone/change", body: { id: "b".repeat(32), change: { action: "account.rename", account: "alice", to: "bob" } }, needs: ["canManageFiles"] },
  { path: "/m/api/phone/captions", body: { account: "alice", posts: [["1", "sun", null, null]] }, needs: ["canDownload"] },
  { path: "/m/api/phone/file?account=alice&path=Image%2F2_1.jpg", body: {}, needs: ["canDownload"], type: "application/octet-stream" },
  { path: `/m/api/own/file?account=alice&name=a.jpg&size=2&modified=0&offset=0&upload=${"a".repeat(32)}`, body: {}, needs: ["canAddFiles"], type: "application/octet-stream" },
];
const READS = [
  "/m/api/access", "/m/api/history", `/m/api/history/${runId}`, "/m/api/settings", "/m/api/storage", "/m/api/account", "/m/api/post?account=alice&path=Image%2F1_1.jpg",
  "/m/api/smooth", "/m/api/smooth/file?key=a", "/m/api/smooth/info?account=alice&path=a", "/m/api/smooth/stream?account=alice&path=a", "/m/api/smooth/lsfg", "/m/api/smooth/lsfg?version=4&bundle=1", "/m/api/duplicates", "/m/api/new", "/m/api/search?q=sun", "/m/api/captions", "/m/api/similar", "/m/api/similar?account=alice&path=Image%2F1_1.jpg",
  "/m/api/downloads", "/m/api/downloads/hint?site=x&account=alice", "/m/api/favorites?account=alice", "/m/api/phone/accounts", "/m/api/phone/archive?account=alice", "/m/api/phone/captions", "/m/api/phone/captions?account=alice", "/m/api/phone/looks", "/m/api/phone/looks?account=alice",
  "/m/api/offline/index", "/m/api/offline/plan", "/m/api/offline/thumb?account=alice&path=Image%2F1_1.jpg", "/m/api/offline/file?account=alice&path=Image%2F1_1.jpg",
  "/m/api/media/copy?account=alice&path=Image%2F1_1.jpg", "/api/media?account=alice&path=Image%2F1_1.jpg",
];

const TLS = { "x-forwarded-proto": "https" };
const phone = async (on: readonly DevicePermission[]) => {
  const { token, device } = await createDevice({ userAgent: "grabberX (Android)", ip: "127.0.0.1", secure: true });
  for (const permission of on) await setDevicePermission(device.id, permission, true);
  return `gather_m=${token}`;
};
const post = ({ path, body, type = "application/json" }: Write, headers: Record<string, string>) =>
  fetch(`http://127.0.0.1:${gateway.port}${path}`, { method: "POST", headers: { "content-type": type, ...headers }, body: JSON.stringify(body) });
/** Every file of the library and of the app's state, without when a phone was last seen. */
const everything = async () => {
  const files = await readdir(box.root, { recursive: true, withFileTypes: true });
  return Promise.all(files.filter((entry) => entry.isFile() && !entry.name.startsWith("devices.json")).map(async (entry) => {
    const full = join(entry.parentPath, entry.name);
    return `${full} ${(await stat(full)).mtimeMs}`;
  }));
};

const others = fc.subarray([...DEVICE_PERMISSIONS]);

holds("a phone changes nothing on the PC without the switch for it, nor another website with it", [fc.constantFrom(...WRITES), others, fc.boolean()], async (write, switches, foreign) => {
  if (write.path === "/m/api/act") expect(phoneActionSchema.safeParse(write.body).success, JSON.stringify(write.body)).toBe(true);
  const before = await everything();
  const cookie = await phone(foreign ? DEVICE_PERMISSIONS : switches.filter((permission) => !write.needs.includes(permission)));
  const answer = await post(write, { ...TLS, cookie, ...(foreign ? { origin: "https://evil.example" } : {}) });
  expect(answer.status).toBe(403);
  expect(await everything()).toEqual(before);
  await revokeAllDevices();
}, { runs: 200, timeout: 60_000, examples: WRITES.flatMap((write): [Write, DevicePermission[], boolean][] => [[write, [...DEVICE_PERMISSIONS], false], [write, [], true]]) });

const asker = fc.constantFrom("nobody", "a made-up session", "a phone signed out", "a phone over plain HTTP");
holds("nobody but a paired phone gets an answer, and what is refused never reaches the app", [fc.constantFrom(...READS, ...WRITES), asker, fc.constantFrom("GET", "HEAD")], async (what, who, method) => {
  reached = 0;
  let cookie = who === "nobody" ? "" : who === "a made-up session" ? `gather_m=${"a".repeat(43)}` : await phone(DEVICE_PERMISSIONS);
  if (who === "a phone signed out") await revokeAllDevices();
  if (who === "nobody") cookie = "gather_n=1";
  const headers = { cookie, "x-forwarded-proto": who === "a phone over plain HTTP" ? "http" : "https" };
  const answer = typeof what === "string" ? await fetch(`http://127.0.0.1:${gateway.port}${what}`, { method, headers }) : await post(what, headers);
  expect(answer.status).toBe(401);
  expect(reached).toBe(0);
  await revokeAllDevices();
}, { runs: 200, examples: [...READS, ...WRITES].map((what) => [what, "nobody", "GET"]) });
