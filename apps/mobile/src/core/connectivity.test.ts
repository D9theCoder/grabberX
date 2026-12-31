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

describe("moving to Offline and back", () => {
  it("moves to Offline once as the connection goes, never stays on Download, and goes back only from Offline", () => {
    expect(offlineMove({ offline: true, was: false, path: "/favorites" })).toBe("/offline");
    expect(offlineMove({ offline: true, was: true, path: "/favorites" })).toBeNull();
    expect(offlineMove({ offline: true, was: false, path: "/offline" })).toBeNull();
    expect(offlineMove({ offline: true, was: true, path: "/offline/account/alice" })).toBeNull();

    expect(offlineMove({ offline: true, was: true, path: "/download" })).toBe("/offline");

    // A shared link keeps the form it is in, and nothing gets ahead of it on the way there.
    expect(offlineMove({ offline: true, was: true, path: "/download", shared: true })).toBeNull();
    expect(offlineMove({ offline: true, was: false, path: "/", shared: true })).toBeNull();

    expect(offlineMove({ offline: false, was: true, path: "/offline" })).toBe("/");
    expect(offlineMove({ offline: false, was: true, path: "/offline/account/alice" })).toBe("/");
    expect(offlineMove({ offline: false, was: true, path: "/history" })).toBeNull();
  });
});
