import { describe, expect, it } from "vitest";
import { isPublicAddress, isPublicUrl } from "@/server/public-url";

describe("isPublicAddress", () => {
  it.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"])("takes %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "127.0.0.1", "127.8.9.10", "0.0.0.0", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "100.101.102.103", "224.0.0.1", "255.255.255.255", "192.0.0.8", "198.18.0.1",
    "::", "::1", "[::1]", "fe80::1", "fe80::1%eth0", "fd7a:115c:a1e0::1", "fc00::1", "ff02::1", "::ffff:127.0.0.1",
    "::ffff:192.168.1.1", "::127.0.0.1", "64:ff9b::7f00:1", "not an address", "",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe("isPublicUrl", () => {
  const resolveTo = (addresses: string[]) => async () => addresses;

  it("takes a public site", async () => {
    expect(await isPublicUrl("https://example.com/a.jpg", resolveTo(["93.184.216.34"]))).toBe(true);
  });

  it("refuses this PC, its network, and names that lead there", async () => {
    for (const url of ["http://127.0.0.1:47821/api/library/backup", "http://2130706433/", "http://0x7f.1/", "http://[::1]:3210/", "http://192.168.1.1/"]) {
      expect(await isPublicUrl(url, resolveTo(["93.184.216.34"]))).toBe(false);
    }
    expect(await isPublicUrl("http://localhost:47821/", resolveTo(["127.0.0.1"]))).toBe(false);
    // One private address among public ones is enough to refuse.
    expect(await isPublicUrl("https://rebind.example/", resolveTo(["93.184.216.34", "10.0.0.5"]))).toBe(false);
  });

  it("refuses a name that doesn't resolve, and anything but http(s)", async () => {
    expect(await isPublicUrl("https://nowhere.invalid/", async () => Promise.reject(new Error("ENOTFOUND")))).toBe(false);
    expect(await isPublicUrl("file:///C:/Windows/win.ini", resolveTo(["93.184.216.34"]))).toBe(false);
    expect(await isPublicUrl("not a url", resolveTo(["93.184.216.34"]))).toBe(false);
  });
});
