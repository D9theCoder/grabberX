import { describe, expect, it } from "vitest";
import { phoneActionSchema } from "@grabberx/shared/lib/mobile-actions";
import type { PcStorage } from "@grabberx/shared/lib/storage";
import type { PcSettings } from "./api";
import { DEFAULT_KEEP } from "./keep";
import { clearPcAction, copiesSummary, keepSummary, limitPcAction, openedBytes, pcStorageRows, whenSummary } from "./storage";

const settings = { offline: { enabled: true, quality: "high", pcCacheMB: 2000 }, drive: { cacheBytes: 10, cacheLimitMB: 2048 } } as unknown as PcSettings;

describe("the PC's storage on the phone", () => {
  it("lists what the PC names, in the app's order, and only what can be cleared as such", () => {
    const storage: PcStorage = {
      items: [
        { id: "appData", bytes: 5, freeBytes: 9 },
        { id: "later", bytes: 5, freeBytes: 9 },
        { id: "thumbs", bytes: 7, limitMB: 1024, freeBytes: 9 },
      ],
      freeBytes: 9,
      offlineOn: true,
      smoothDays: 7,
    };
    expect(pcStorageRows(storage, settings, null)).toEqual([
      { id: "thumbs", bytes: 7, limitMB: 1024, freeBytes: 9, clearable: true },
      { id: "appData", bytes: 5, limitMB: undefined, freeBytes: 9, clearable: false },
    ]);
  });

  it("shows an older PC's limits and sizes, and nothing it doesn't have", () => {
    const smooth = { items: [], usedBytes: 3, limitBytes: 9 } as unknown as Parameters<typeof pcStorageRows>[2];
    expect(pcStorageRows(null, settings, smooth).map(({ id, bytes, limitMB, clearable }) => [id, bytes, limitMB, clearable])).toEqual([
      ["phoneCopies", null, 2000, false],
      ["driveCache", 10, 2048, true],
      ["smooth", 3, undefined, true],
    ]);
    expect(pcStorageRows(null, { offline: settings.offline } as PcSettings, null).map(({ id }) => id)).toEqual(["phoneCopies"]);
  });

  it("asks an older PC with the actions it knows, and every action is one the PC takes", () => {
    const actions = [
      clearPcAction("driveCache", true),
      clearPcAction("smooth", true),
      clearPcAction("thumbs", false),
      limitPcAction("phoneCopies", 1024, true),
      limitPcAction("driveCache", 1024, true),
      limitPcAction("smooth", 1024, false),
    ];
    expect(actions.map(({ action }) => action)).toEqual(["drive.clearCache", "smooth.clear", "storage.clear", "offline.save", "drive.save", "storage.limit"]);
    for (const action of actions) expect(phoneActionSchema.safeParse(action).success).toBe(true);
  });
});

describe("what is saved, in words", () => {
  it("names what is kept", () => {
    expect(keepSummary(DEFAULT_KEEP)).toBe("Nothing yet");
    expect(keepSummary({ ...DEFAULT_KEEP, favorites: true, pinned: { "a/1.jpg": 1 }, accounts: { a: { media: "both", newest: null }, b: { media: "both", newest: 50 } } })).toBe(
      "Favorites, 2 accounts, 1 file by hand",
    );
    expect(keepSummary({ ...DEFAULT_KEEP, autoOpened: "images" })).toBe("What you open");
  });

  it("says when saving may happen, and how copies are made", () => {
    expect(whenSummary({ onlyWhenCharging: false, onlyUnmetered: false })).toBe("Any time");
    expect(whenSummary({ onlyWhenCharging: true, onlyUnmetered: true })).toBe("While charging, on Wi-Fi");
    expect(copiesSummary(settings.offline)).toMatch(/, newest first$/);
    expect(copiesSummary({ ...settings.offline, enabled: false })).toBe("Off");
  });

  it("counts only what its own limit would let go of", () => {
    const file = (id: string) => ({ id }) as Parameters<Parameters<typeof openedBytes>[1]>[0];
    const wanted = [
      { file: file("a"), reason: "opened" as const },
      { file: file("b"), reason: "pinned" as const },
      { file: file("c"), reason: "opened" as const },
    ];
    expect(openedBytes(wanted, ({ id }) => (id === "c" ? null : 10))).toBe(10);
  });
});
