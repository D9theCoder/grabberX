import { describe, expect, it } from "vitest";
import { isLocalHost, parseBrowseMessage } from "../../../../electron/lib.cjs";

describe("a page read in the shell's browser window", () => {
  it("can't reach this PC or its network", () => {
    for (const host of ["localhost", "127.0.0.1", "192.168.1.1", "10.0.0.2", "172.20.0.1", "169.254.1.1", "[::1]", "[fe80::1]", "router", "nas.local"]) {
      expect([host, isLocalHost(host)]).toEqual([host, true]);
    }
    for (const host of ["example.com", "8.8.8.8", "172.32.0.1", "[2606:4700::1111]"]) expect([host, isLocalHost(host)]).toEqual([host, false]);
  });

  it("is only ever an address on the web, and is shown only when that is asked for", () => {
    expect(parseBrowseMessage({ kind: "browse", id: 1, url: "https://a.example/", mayShow: true })).toEqual({ kind: "browse", id: 1, url: "https://a.example/", mayShow: true });
    expect(parseBrowseMessage({ kind: "browse", id: 1, url: "https://a.example/", mayShow: "yes" })).toMatchObject({ mayShow: false });
    expect(parseBrowseMessage({ kind: "browse", id: 1, url: "file:///C:/Windows/win.ini" })).toBeNull();
    expect(parseBrowseMessage({ kind: "browse-stop", id: 2 })).toEqual({ kind: "browse-stop", id: 2 });
    expect(parseBrowseMessage("shutdown-done")).toBeNull();
  });
});
