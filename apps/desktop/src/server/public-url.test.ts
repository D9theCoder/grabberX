import { describe, expect, it } from "vitest";
import { isPublicUrl } from "@/server/public-url";

describe("isPublicUrl", () => {
  const resolveTo = (addresses: string[]) => async () => addresses;

  it("takes a public site, and refuses this PC, its network, what leads there and what isn't http(s)", async () => {
    expect(await isPublicUrl("https://example.com/a.jpg", resolveTo(["93.184.216.34"]))).toBe(true);

    for (const url of ["http://127.0.0.1:47821/api/library/backup", "http://2130706433/", "http://0x7f.1/", "http://[::1]:3210/", "http://192.168.1.1/"]) {
      expect(await isPublicUrl(url, resolveTo(["93.184.216.34"]))).toBe(false);
    }
    expect(await isPublicUrl("http://localhost:47821/", resolveTo(["127.0.0.1"]))).toBe(false);
    // One private address among public ones is enough to refuse.
    expect(await isPublicUrl("https://rebind.example/", resolveTo(["93.184.216.34", "10.0.0.5"]))).toBe(false);

    expect(await isPublicUrl("https://nowhere.invalid/", async () => Promise.reject(new Error("ENOTFOUND")))).toBe(false);
    expect(await isPublicUrl("file:///C:/Windows/win.ini", resolveTo(["93.184.216.34"]))).toBe(false);
    expect(await isPublicUrl("not a url", resolveTo(["93.184.216.34"]))).toBe(false);
  });
});
