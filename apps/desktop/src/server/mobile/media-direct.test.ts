import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/media/route";
import { etagOf } from "@/server/media";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { serveMobileMedia } from "@/server/mobile/hooks";
import { saveSettings } from "@/server/store";

let sandbox = "";
let gateway: GatewayHandle;
let version = "";

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-direct-"));
  process.env.GATHER_HOME = join(sandbox, "home");
  const media = join(sandbox, "library");
  const account = join(media, "username");
  await mkdir(join(account, "Image"), { recursive: true });
  await mkdir(join(account, "Video"), { recursive: true });
  const photo = join(account, "Image", "100_1.png");
  await writeFile(photo, await sharp({ create: { width: 64, height: 48, channels: 3, background: "#369" } }).png().toBuffer());
  await writeFile(join(account, "Image", "200_1.jpg"), "");
  await writeFile(join(account, "Video", "300_1.mp4"), "0123456789".repeat(30_000));
  await saveSettings({ mediaRoot: media });
  version = etagOf(await stat(photo)).replaceAll('"', "");
  // Nothing listens upstream, so an answer that is not a 502 came from the gateway itself.
  gateway = await startGateway({
    port: 0,
    host: "127.0.0.1",
    upstreamPort: 1,
    authorize: (token) => token === "good",
    onMedia: serveMobileMedia,
  });
});

afterAll(async () => {
  await gateway.close();
  delete process.env.GATHER_HOME;
  await rm(sandbox, { recursive: true, force: true });
});

const url = (query: string) => `http://127.0.0.1:${gateway.port}/api/media?${query}`;
const PHOTO = "account=username&path=Image%2F100_1.png";
const VIDEO = "account=username&path=Video%2F300_1.mp4";

describe("the gateway's own /api/media", () => {
  it.each<[string, () => string, Record<string, string>, number]>([
    ["a photo", () => PHOTO, {}, 200],
    ["a versioned photo", () => `${PHOTO}&v=${version}`, {}, 200],
    ["a download", () => `${PHOTO}&download=1`, {}, 200],
    ["a thumbnail", () => `${PHOTO}&thumb=480`, {}, 200],
    ["an unknown thumbnail size", () => `${PHOTO}&thumb=999`, {}, 400],
    ["a video with no poster", () => `${VIDEO}&thumb=480`, {}, 404],
    ["a whole video", () => VIDEO, {}, 200],
    ["a range", () => VIDEO, { range: "bytes=10-19" }, 206],
    ["a suffix range", () => VIDEO, { range: "bytes=-5" }, 206],
    ["a range past the end", () => VIDEO, { range: "bytes=999999-" }, 416],
    ["a matching etag", () => PHOTO, { "if-none-match": "" }, 304],
    ["an empty file", () => "account=username&path=Image%2F200_1.jpg", {}, 200],
    ["a missing file", () => "account=username&path=Image%2F999_1.jpg", {}, 404],
    ["a path that climbs out", () => "account=username&path=..%2Fx.jpg", {}, 400],
    ["an invalid account", () => "account=..&path=x.jpg", {}, 400],
  ])("answers %s as the app does", async (_name, query, given, status) => {
    const headers = "if-none-match" in given ? { "if-none-match": `"${version}"` } : given;
    const app = await GET(new Request(`http://127.0.0.1/api/media?${query()}`, { headers }));
    const phone = await fetch(url(query()), { headers: { ...headers, cookie: "gather_m=good" } });
    expect(app.status).toBe(status);
    expect(phone.status).toBe(status);
    for (const [name, value] of app.headers) expect(phone.headers.get(name), name).toBe(value);
    expect(phone.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(Buffer.from(await phone.arrayBuffer()).equals(Buffer.from(await app.arrayBuffer()))).toBe(true);
  });

  it("answers HEAD with the headers and no body", async () => {
    const res = await fetch(url(VIDEO), { method: "HEAD", headers: { cookie: "gather_m=good" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("300000");
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  it("still needs a session", async () => {
    expect((await fetch(url(PHOTO))).status).toBe(401);
    expect((await fetch(url(PHOTO), { headers: { cookie: "gather_m=bad" } })).status).toBe(401);
  });

  it("survives a phone that hangs up in the middle of a file", async () => {
    const abort = new AbortController();
    const res = await fetch(url(VIDEO), { headers: { cookie: "gather_m=good" }, signal: abort.signal });
    await res.body!.getReader().read();
    abort.abort();
    expect((await fetch(url(PHOTO), { headers: { cookie: "gather_m=good" } })).status).toBe(200);
  });
});
