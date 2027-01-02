import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { escapeHtml, isLocalHost, mayAsk, nextPageOf, parseBrowseMessage, SharedNames } from "../../../../electron/lib.cjs";

describe("a page read in the shell's browser window", () => {
  it("is only ever an address on the web, and can't reach this PC or its network", () => {
    for (const host of ["localhost", "127.0.0.1", "192.168.1.1", "10.0.0.2", "172.20.0.1", "169.254.1.1", "[::1]", "[fe80::1]", "router", "nas.local", "nas.home", "localhost.", "127.0.0.1.", "127.1", "0x7f000001", "0177.0.0.1", "2130706433", "[::]", "[::ffff:127.0.0.1]", "[2002:7f00:1::]", "[64:ff9b::7f00:1]"]) {
      expect([host, isLocalHost(host)]).toEqual([host, true]);
    }
    for (const host of ["example.com", "8.8.8.8", "172.32.0.1", "[2606:4700::1111]"]) expect([host, isLocalHost(host)]).toEqual([host, false]);

    expect(parseBrowseMessage({ kind: "browse", id: 1, url: "https://a.example/" })).toEqual({ kind: "browse", id: 1, url: "https://a.example/" });
    expect(parseBrowseMessage({ kind: "browse", id: 1, url: "file:///C:/Windows/win.ini" })).toBeNull();
    expect(parseBrowseMessage({ kind: "browse-stop", id: 2 })).toEqual({ kind: "browse-stop", id: 2 });
    expect(parseBrowseMessage("shutdown-done")).toBeNull();
  });

  it("holds back only what goes over the network or comes from the disk, and lets what has no host through", () => {
    const none = new Set<string>();
    for (const scheme of ["http", "https", "ws", "wss"]) {
      expect(mayAsk(`${scheme}://192.168.1.1/x`, none)).toBe(false);
      expect(mayAsk(`${scheme}://192.168.1.1/x`, new Set(["192.168.1.1"]))).toBe(true);
      expect(mayAsk(`${scheme}://example.com/x`, none)).toBe(true);
    }
    for (const url of ["data:image/png;base64,AAAA", "blob:https://example.com/1", "about:blank"]) expect([url, mayAsk(url, none)]).toEqual([url, true]);
    expect(mayAsk("file:///C:/Windows/win.ini", none)).toBe(false);
  });

  holds("goes on only to a page of its own site, and no address a page names makes it fail", [fc.oneof(fc.string(), fc.webUrl(), fc.constantFrom("https://a.example/2", "http://[", "javascript:1", null, undefined))], (next) => {
    const url = "https://a.example/1";
    const went = nextPageOf({ url, next });
    expect(went).toBe(typeof next === "string" && /^https?:/i.test(next.trim()) && URL.canParse(next) && new URL(next).host === "a.example" ? next : null);
    expect(nextPageOf({ url: next, next: url }) ?? url).toBe(url);
  });

  holds("a name is let go of when its last user is done, however often one says so", [fc.array(fc.record({ name: fc.constantFrom("a", "b"), release: fc.nat(8) }), { maxLength: 12 })], (steps) => {
    const names = new SharedNames();
    const users: { name: string; letGo: () => void; held: boolean }[] = [];
    for (const { name, release } of steps) {
      users.push({ name, letGo: names.hold(name), held: true });
      const done = users[release];
      if (done) {
        done.letGo();
        done.held = false;
      }
      for (const each of ["a", "b"]) expect(names.has(each)).toBe(users.some((user) => user.held && user.name === each));
    }
  });

  holds("text from elsewhere stays text on a page the shell writes", [fc.string({ unit: fc.constantFrom("<", ">", "&", '"', "'", "a", ";") })], (text) => {
    const written = escapeHtml(text);
    expect(written).not.toMatch(/[<>"']/);
    const back: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };
    expect(written.replace(/&(?:lt|gt|quot|#39|amp);/g, (sign) => back[sign]!)).toBe(text);
  });
});
