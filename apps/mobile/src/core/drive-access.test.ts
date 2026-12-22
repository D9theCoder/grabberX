import { describe, expect, it } from "vitest";
import { driveAccessWords, driveWaitWords } from "./drive-access";
import type { DriveAccess } from "./drive-access";

const words = (change: Partial<DriveAccess>) =>
  driveAccessWords({ available: true, held: false, problem: null, refused: null, allowed: false, away: false, insecure: false, ...change });

describe("driveAccessWords", () => {
  it("asks a phone paired over plain HTTP to pair again, with the switch on and while the PC is away too", () => {
    for (const change of [{ allowed: true }, { allowed: true, refused: "Pair this phone again" }, { away: true }]) {
      const said = words({ insecure: true, ...change });
      expect(said).toMatchObject({ warn: true, pairAgain: true });
      expect(said.hint).toContain("Pair it again");
    }
  });

  it("doesn't call the switch off while the PC, which alone knows, is away", () => {
    expect(words({ away: true }).hint).not.toMatch(/^Off/);
    expect(words({ allowed: false }).hint).toMatch(/^Off/);
  });

  it("offers pairing again only where that helps", () => {
    for (const change of [{ held: true }, { held: true, problem: "expired" as const }, { refused: "Not ready" }, { allowed: true }, { away: true }, { available: false }]) {
      expect(words(change).pairAgain).toBe(false);
    }
    expect(words({ refused: "Not ready", allowed: true }).hint).toBe("Not ready");
  });
});

describe("driveWaitWords", () => {
  const drive = { held: true, files: null, partial: false, listing: false, problem: null, locked: false };

  it("doesn't blame the PC while Drive's first list is on its way", () => {
    expect(driveWaitWords({ ...drive, listing: true })).toContain("Reading");
    expect(driveWaitWords({ ...drive, files: [1], partial: true, listing: true, problem: "offline" })).toContain("Reading");
    expect(driveWaitWords({ ...drive, problem: "offline" })).toContain("tries again");
    expect(driveWaitWords({ ...drive, files: [], locked: true })).toContain("key");
  });

  it("leaves it to the PC once Drive is read whole, and without access", () => {
    expect(driveWaitWords({ ...drive, files: [] })).toBeNull();
    expect(driveWaitWords({ ...drive, files: [], problem: "limited" })).toBeNull();
    expect(driveWaitWords({ ...drive, held: false })).toBeNull();
  });
});
