import { describe, expect, it } from "vitest";
import { canAskDrive, isAppOffline, offlineMove } from "./connectivity";

const reach = { online: true as boolean | null, unreachable: true, driveProblem: null };

describe("whether the app is offline", () => {
  it("is offline only without both the PC and the internet, and asks Google Drive for nothing without internet", () => {
    expect(isAppOffline({ ...reach, online: false })).toBe(true);
    expect(isAppOffline({ ...reach, online: true })).toBe(false);
    // A router without internet still reaches the PC.
    expect(isAppOffline({ ...reach, online: false, unreachable: false })).toBe(false);

    expect(canAskDrive({ ...reach, online: false, unreachable: false })).toBe(false);
    expect(canAskDrive({ ...reach, online: true })).toBe(true);
    expect(canAskDrive({ ...reach, online: null })).toBe(true);
    expect(canAskDrive({ ...reach, online: null, driveProblem: "offline" })).toBe(false);
  });
});

describe("the Library's Offline tag", () => {
  it("turns with the connection while the Library is in front, once, and moves no other page", () => {
    expect(offlineMove({ offline: true, was: false, path: "/" })).toBe("/offline");
    expect(offlineMove({ offline: false, was: true, path: "/offline" })).toBe("/");
    for (const path of ["/", "/offline", "/offline/account/alice", "/favorites", "/download", "/history"]) {
      // Turned by hand, it stays as it was put.
      expect(offlineMove({ offline: true, was: true, path })).toBeNull();
      expect(offlineMove({ offline: false, was: false, path })).toBeNull();
      if (path === "/" || path === "/offline") continue;
      expect(offlineMove({ offline: true, was: false, path })).toBeNull();
      expect(offlineMove({ offline: false, was: true, path })).toBeNull();
    }
    // Nothing gets ahead of a shared link on its way to the form.
    expect(offlineMove({ offline: true, was: false, path: "/", shared: true })).toBeNull();
  });
});
