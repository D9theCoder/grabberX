import { describe, expect, it } from "vitest";
import { formatBytes, formatCount } from "@/lib/format";
import type { OfflineEngineStatus, OfflinePlanTotals } from "@/lib/offline";
import { describeOfflineStatus, describePhoneSync, formatEta } from "@/lib/offline-status";
import { INITIAL_SNAPSHOT } from "@/lib/offline-sync";
import type { OfflineSyncSnapshot } from "@/lib/offline-sync";

describe("formatEta", () => {
  it("says nothing when there is nothing to wait for or no estimate yet", () => {
    expect(formatEta(null)).toBeNull();
    expect(formatEta(0)).toBeNull();
    expect(formatEta(-5)).toBeNull();
  });

  it("rounds to a figure a person can plan around", () => {
    expect(formatEta(30)).toBe("about a minute");
    expect(formatEta(89)).toBe("about a minute");
    expect(formatEta(600)).toBe("about 10 min");
    expect(formatEta(5000)).toBe("about 83 min");
    expect(formatEta(3600)).toBe("about 60 min");
    expect(formatEta(3 * 3600)).toBe("about 3 hours");
  });

  it("switches from minutes to hours at 90 minutes, with the singular for one hour", () => {
    expect(formatEta(5340)).toBe("about 89 min");
    expect(formatEta(5399)).toBe("about 1 hour");
    expect(formatEta(5400)).toBe("about 2 hours");
  });
});

const totals = (over: Partial<OfflinePlanTotals> = {}): OfflinePlanTotals => ({
  planned: 10,
  ready: 4,
  pending: 6,
  failed: 0,
  readyBytes: 4000,
  pendingBytes: 6000,
  ...over,
});

const pcStatus = (over: Partial<OfflineEngineStatus> = {}): OfflineEngineStatus => ({
  enabled: true,
  running: true,
  paused: null,
  totals: totals(),
  working: [],
  etaSeconds: 600,
  cacheBytes: 0,
  estimate: { imageCount: 10, videoCount: 0, estimatedBytes: 10_000, readyCount: 4, readyBytes: 4000, overBudget: false },
  encoder: { ffmpegAvailable: true, label: "x264" } as OfflineEngineStatus["encoder"],
  ...over,
});

describe("describeOfflineStatus", () => {
  it("says when the feature is off, and when no file matches the settings", () => {
    expect(describeOfflineStatus(pcStatus({ enabled: false })).headline).toBe("Offline sync is off.");
    expect(describeOfflineStatus(pcStatus({ totals: totals({ planned: 0, ready: 0, pending: 0 }) })).headline).toBe("No files match these settings yet.");
  });

  it("reports progress and the time left while it works", () => {
    const text = describeOfflineStatus(pcStatus());
    expect(text.headline).toContain(`${formatCount(4)} of ${formatCount(10)} files ready (${formatBytes(4000)})`);
    expect(text.detail).toBe("Preparing the rest, about 10 min to go.");
    expect(describeOfflineStatus(pcStatus({ etaSeconds: null })).detail).toBe("Preparing the rest.");
  });

  it("explains a pause and promises to continue", () => {
    expect(describeOfflineStatus(pcStatus({ paused: "download" })).detail).toMatch(/paused while a download runs/i);
    expect(describeOfflineStatus(pcStatus({ paused: "battery" })).detail).toMatch(/battery.*plugged in/i);
  });

  it("says everything is ready, and mentions the budget and skipped files when they matter", () => {
    const done = totals({ ready: 10, pending: 0, readyBytes: 9000 });
    expect(describeOfflineStatus(pcStatus({ totals: done })).headline).toBe(`All ${formatCount(10)} files are ready (${formatBytes(9000)}).`);
    const over = describeOfflineStatus(
      pcStatus({ totals: totals({ ready: 8, pending: 0, failed: 2, readyBytes: 9000 }), estimate: { ...pcStatus().estimate, overBudget: true } }),
    );
    expect(over.headline).toContain("newest files that fit");
    expect(over.headline).toContain(`${formatCount(2)} could not be converted and are skipped.`);
  });

  it("does not count skipped files as still to do", () => {
    const text = describeOfflineStatus(pcStatus({ totals: totals({ planned: 10, ready: 4, pending: 4, failed: 2 }) }));
    expect(text.headline).toContain(`${formatCount(4)} of ${formatCount(8)}`);
  });
});

type PhoneOverrides = Omit<Partial<OfflineSyncSnapshot>, "copies"> & { copies?: Partial<OfflineSyncSnapshot["copies"]> };

const phone = (over: PhoneOverrides = {}): OfflineSyncSnapshot => ({
  ...INITIAL_SNAPSHOT,
  ...over,
  copies: { ...INITIAL_SNAPSHOT.copies, ...over.copies },
});

describe("describePhoneSync", () => {
  it("names what the phone is waiting for, and says it carries on by itself", () => {
    expect(describePhoneSync(phone({ phase: "waiting", waiting: "network" })).detail).toMatch(/carries on by itself/);
    expect(describePhoneSync(phone({ phase: "waiting", waiting: "pc" })).headline).toBe("Can't reach your PC.");
    expect(describePhoneSync(phone({ phase: "waiting", waiting: "storage" })).headline).toBe("This phone is out of storage.");
    const err = describePhoneSync(phone({ phase: "waiting", waiting: "error", errorDetail: "storage: SecurityError: blocked" }));
    expect(err.headline).toBe("Offline sync ran into a problem on this phone.");
    expect(err.detail).toBe("storage: SecurityError: blocked");
  });

  it("explains why the PC is not preparing copies", () => {
    const base = { phase: "waiting", waiting: "preparing", copies: { pending: 3, planned: 9, done: 6 } } as const;
    expect(describePhoneSync(phone({ ...base, pcPaused: "battery" })).detail).toMatch(/battery/);
    expect(describePhoneSync(phone({ ...base, pcPaused: "download" })).detail).toMatch(/downloading/);
    expect(describePhoneSync(phone({ ...base, etaSeconds: 1200 })).detail).toBe("About 20 min to go.");
    expect(describePhoneSync(phone(base)).detail).toBeNull();
    expect(describePhoneSync(phone(base)).headline).toBe("Waiting for the PC to prepare 3 more copies.");
    expect(describePhoneSync(phone({ ...base, copies: { pending: 1, planned: 9, done: 8 } })).headline).toBe("Waiting for the PC to prepare 1 more copy.");
  });

  it("shows copy progress while saving copies and thumbnail progress otherwise", () => {
    const copying = describePhoneSync(phone({ phase: "syncing", copies: { planned: 20, done: 5, pending: 3 } }));
    expect(copying.headline).toBe("Saving offline copies, 5 of 20.");
    const thumbs = describePhoneSync(phone({ phase: "syncing", thumbs: { done: 40, total: 100 } }));
    expect(thumbs.headline).toBe("Saving thumbnails, 40 of 100.");
    expect(describePhoneSync(phone({ phase: "syncing" })).headline).toBe("Checking the library.");
  });

  it("speaks plainly about the states a person causes or the PC decides", () => {
    expect(describePhoneSync(phone({ phase: "paused" })).headline).toBe("Sync is paused.");
    expect(describePhoneSync(phone({ phase: "disabled" })).headline).toMatch(/PC Settings/);
    expect(describePhoneSync(phone({ phase: "revoked" })).headline).toMatch(/removed from grabberX/);
  });

  it("reports a finished sync with the size, or says there is nothing yet", () => {
    expect(describePhoneSync(phone({ copies: { planned: 4, done: 4, bytes: 2048 } })).headline).toBe(
      `All ${formatCount(4)} offline copies are saved (${formatBytes(2048)}).`,
    );
    expect(describePhoneSync(phone()).headline).toBe("Nothing to save yet.");
    expect(describePhoneSync(phone({ thumbs: { done: 3, total: 3 } })).headline).toBe("Thumbnails are saved.");
  });
});
