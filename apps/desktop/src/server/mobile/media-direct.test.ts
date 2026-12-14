import { stat } from "node:fs/promises";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/media/route";
import { etagOf } from "@/server/media";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { serveMobileMedia } from "@/server/mobile/hooks";
import { saveSettings } from "@/server/store";
import { put, fileSandbox } from "@/test/kit";

const box = fileSandbox();
let gateway: GatewayHandle;
let version = "";

beforeAll(async () => {
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#369" } }).png().toBuffer();
  const photo = await put(box.media, "username/Image/100_1.png", png);
  await put(box.media, "username/Image/200_1.jpg", "");
  await put(box.media, "username/Video/300_1.mp4", "0123456789".repeat(30_000));
  await saveSettings({ mediaRoot: box.media });
  version = etagOf(await stat(photo)).replaceAll('"', "");
  // Nothing listens upstream, so an answer that is not a 502 came from the gateway itself.
  const options = { port: 0, host: "127.0.0.1", upstreamPort: 1, onMedia: serveMobileMedia };
  gateway = await startGateway({ ...options, authorize: (token) => token === "good" });
});

afterAll(() => gateway.close());

const COOKIE = { cookie: "gather_m=good" };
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
    const phone = await fetch(url(query()), { headers: { ...headers, ...COOKIE } });
    expect([app.status, phone.status]).toEqual([status, status]);
    for (const [name, value] of app.headers) expect(phone.headers.get(name), name).toBe(value);
    expect(phone.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(Buffer.from(await phone.arrayBuffer()).equals(Buffer.from(await app.arrayBuffer()))).toBe(true);
  });

  it("answers HEAD with the headers and no body", async () => {
    const res = await fetch(url(VIDEO), { method: "HEAD", headers: COOKIE });
    expect([res.status, res.headers.get("content-length")]).toEqual([200, "300000"]);
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  it("still needs a session", async () => {
    expect((await fetch(url(PHOTO))).status).toBe(401);
    expect((await fetch(url(PHOTO), { headers: { cookie: "gather_m=bad" } })).status).toBe(401);
  });

  it("survives a phone that hangs up in the middle of a file", async () => {
    const abort = new AbortController();
    const res = await fetch(url(VIDEO), { headers: COOKIE, signal: abort.signal });
    await res.body!.getReader().read();
    abort.abort();
    expect((await fetch(url(PHOTO), { headers: COOKIE })).status).toBe(200);
  });
});
