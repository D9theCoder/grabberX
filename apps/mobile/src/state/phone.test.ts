import type { Walk } from "@grabberx/shared/lib/phone-walk";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import { checkpointFromIso } from "@grabberx/shared/lib/twitter-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = {
  readState: vi.fn(),
  readFiles: vi.fn(),
  readAccounts: vi.fn(),
  dropMissing: vi.fn(),
  move: vi.fn(),
  readWalks: vi.fn(),
  readArchive: vi.fn(),
  enqueue: vi.fn(),
  onChange: vi.fn((_listener: (what: readonly string[]) => void) => () => {}),
};

vi.mock("react", () => ({ useSyncExternalStore: () => null }));
vi.mock("react-native", () => ({ PermissionsAndroid: { PERMISSIONS: {}, request: async () => "granted" }, Platform: { OS: "android", Version: 35 } }));
vi.mock("./storage", () => ({ readDocNow: (_name: string, parse: (text: string | null) => unknown) => parse(null), writeDocNow: vi.fn() }));
vi.mock("./open-link", () => ({ openForPhone: async (spec: unknown) => ({ spec }) }));
vi.mock("../../modules/phone-downloads", () => ({
  phoneDownloadsAvailable: true,
  readPhoneState: () => native.readState(),
  readPhoneFiles: () => native.readFiles(),
  readPhoneAccounts: () => native.readAccounts(),
  dropMissingPhoneFiles: () => native.dropMissing(),
  movePhoneFiles: (from: string, to: string, paths: string[]) => native.move(from, to, paths),
  onPhoneChange: (listener: (what: readonly string[]) => void) => native.onChange(listener),
  readPhoneWalks: (folder: string) => native.readWalks(folder),
  readPhoneArchive: (folder: string) => native.readArchive(folder),
  enqueuePhoneJobs: (jobs: unknown[]) => native.enqueue(jobs),
  forgetPhoneJob: vi.fn(),
  resumePhoneWork: vi.fn(),
  signInOnPhone: vi.fn(),
}));

const state = (jobs: unknown[] = []) => ({ jobs, hold: null, sync: { running: false, problem: null, at: 0, waiting: 0, waitingBytes: 0 }, engine: null, signedIn: ["x"], open: true, canOpen: true, files: 0, bytes: 0, syncedBytes: 0, root: "", archives: "", parts: "" });

describe("where an update of the phone's stops", () => {
  const spec = { ...createDefaultSpec({ defaultMedia: "all", cookies: { browser: "none" } }), site: "x" as const, account: "alice" };
  const job = { id: "1", folder: "alice", site: "x", spec, status: "done", saved: 3, skipped: 0, failed: 0, createdAt: 1, startedAt: Date.parse("2026-11-01T00:00:00Z"), endedAt: 3, reason: null, synced: true };
  const newest = checkpointFromIso("x", "2026-10-01T00:00:00Z", 0)!;
  interface Queued {
    steps: string[][];
    walk?: Walk;
    walkKey?: string;
  }
  const queued = () => (native.enqueue.mock.calls.at(-1)![0] as Queued[])[0]!;

  beforeEach(() => {
    vi.resetModules();
    native.readState.mockReset().mockResolvedValue(state([job]));
    native.readFiles.mockReset().mockResolvedValue([]);
    native.readAccounts.mockReset().mockResolvedValue([]);
    native.dropMissing.mockReset().mockResolvedValue(undefined);
    native.readWalks.mockReset().mockResolvedValue([]);
    native.readArchive.mockReset().mockResolvedValue([`twitter${newest}_0_1`]);
    native.enqueue.mockReset().mockResolvedValue(true);
  });

  it("is the archive's newest post for an account from before downloads kept how far they got, and the archive is read once", async () => {
    const phone = await import("./phone");
    await phone.updateOnPhone(["alice"]);
    const first = queued();
    expect(first.walk!.orders).toEqual([{ role: "news", site: "x", stop: newest }]);

    native.readWalks.mockResolvedValue([{ ...first.walk!, facts: [{ top: newest, low: newest, ended: true, missed: [] }] }]);
    await phone.updateOnPhone(["alice"]);
    expect(queued().walk!.orders).toEqual([{ role: "news", site: "x", stop: newest }]);
    expect(queued().walkKey).toBe(first.walkKey);
    expect(native.readArchive).toHaveBeenCalledTimes(1);
  });

  it("is given to dates that were asked for once by those dates alone", async () => {
    const phone = await import("./phone");
    await phone.updateOnPhone(["alice"], { limit: { kind: "since", from: "2026-01-01" } });
    expect(queued().walk).toBeUndefined();
    expect(queued().steps.flat()).not.toContain("--grabberx");
  });
});

describe("phone startup split", () => {
  beforeEach(() => {
    vi.resetModules();
    native.readState.mockReset().mockResolvedValue(state());
    native.readFiles.mockReset().mockResolvedValue([{ folder: "alice", path: "Image/1.jpg", site: "x", size: 10, mtime: 1, uri: "file:///1.jpg", sent: 0 }]);
    native.readAccounts.mockReset().mockResolvedValue([]);
    native.dropMissing.mockReset().mockResolvedValue(undefined);
    native.onChange.mockClear();
  });

  it("reads only files during boot and defers state, accounts and missing-file pruning", async () => {
    const phone = await import("./phone");
    await phone.startPhoneFiles();
    expect(native.readFiles).toHaveBeenCalledTimes(1);
    expect(native.readState).not.toHaveBeenCalled();
    expect(native.readAccounts).not.toHaveBeenCalled();
    expect(native.dropMissing).not.toHaveBeenCalled();
    expect(phone.phoneNow().files).toHaveLength(1);

    await phone.startPhoneRest();
    expect(native.readState).toHaveBeenCalledTimes(1);
    expect(native.readAccounts).toHaveBeenCalledTimes(1);
    expect(native.dropMissing).toHaveBeenCalledTimes(1);
    expect(phone.phoneNow().state?.open).toBe(true);
  });

  it("moves this phone's own files after a split, whatever the case of their folder, once nothing uses them", async () => {
    native.readFiles.mockResolvedValue(["Image/1.jpg", "Image/2.jpg"].map((path) => ({ folder: "Alice", path, site: "x", size: 10, mtime: 1, uri: "file:///1.jpg", sent: 1 })));
    native.move.mockReset().mockResolvedValueOnce(-1).mockResolvedValue(1);
    const phone = await import("./phone");
    await phone.startPhoneFiles();
    phone.followSplit("alice", [{ account: "alice_x", folder: "Image", filename: "1.jpg" }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.move.mock.calls).toEqual([["Alice", "alice_x", ["Image/1.jpg"]]]);

    // A sync had them; it says when it is done.
    const changed = native.onChange.mock.calls[0]![0];
    changed(["sync"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.move).toHaveBeenCalledTimes(2);
    changed(["sync"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.move).toHaveBeenCalledTimes(2);
  });
});
