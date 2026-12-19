import { describe, expect, it } from "vitest";
import { canAskDrive, isAppOffline, offlineMove } from "./connectivity";

const reach = { online: true as boolean | null, unreachable: true, driveProblem: null };

describe("whether the app is offline", () => {
  it("needs both the PC and the internet to be gone", () => {
    expect(isAppOffline({ ...reach, online: false })).toBe(true);
    expect(isAppOffline({ ...reach, online: true })).toBe(false);
    // A router without internet still reaches the PC.
    expect(isAppOffline({ ...reach, online: false, unreachable: false })).toBe(false);
  });

  it("goes by Google Drive's answer in a build that can't tell", () => {
    expect(isAppOffline({ ...reach, online: null })).toBe(false);
    expect(isAppOffline({ ...reach, online: null, driveProblem: "offline" })).toBe(true);
    expect(isAppOffline({ ...reach, online: null, driveProblem: "limited" })).toBe(false);
    // What Drive said a while ago doesn't outweigh Android.
    expect(isAppOffline({ ...reach, online: true, driveProblem: "offline" })).toBe(false);
  });

  it("asks Google Drive for nothing without internet, even before the PC has been tried", () => {
    expect(canAskDrive({ ...reach, online: false, unreachable: false })).toBe(false);
    expect(canAskDrive({ ...reach, online: true })).toBe(true);
    expect(canAskDrive({ ...reach, online: null })).toBe(true);
    expect(canAskDrive({ ...reach, online: null, driveProblem: "offline" })).toBe(false);
  });
});

describe("moving to Offline and back", () => {
  it("moves once as the connection goes, then leaves the other tabs alone", () => {
    expect(offlineMove({ offline: true, was: false, path: "/favorites" })).toBe("/offline");
    expect(offlineMove({ offline: true, was: true, path: "/favorites" })).toBeNull();
    expect(offlineMove({ offline: true, was: false, path: "/offline" })).toBeNull();
    expect(offlineMove({ offline: true, was: true, path: "/offline/account/alice" })).toBeNull();
  });

  it("never stays on Download while offline", () => {
    expect(offlineMove({ offline: true, was: true, path: "/download" })).toBe("/offline");
  });

  it("goes back to the Library only from Offline", () => {
    expect(offlineMove({ offline: false, was: true, path: "/offline" })).toBe("/");
    expect(offlineMove({ offline: false, was: true, path: "/offline/account/alice" })).toBe("/");
    expect(offlineMove({ offline: false, was: true, path: "/history" })).toBeNull();
  });
});
