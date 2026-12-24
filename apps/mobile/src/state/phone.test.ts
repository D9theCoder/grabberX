import { beforeEach, describe, expect, it, vi } from "vitest";

const native = {
  readState: vi.fn(),
  readFiles: vi.fn(),
  readAccounts: vi.fn(),
  dropMissing: vi.fn(),
  move: vi.fn(),
  onChange: vi.fn((_listener: (what: readonly string[]) => void) => () => {}),
};

vi.mock("react", () => ({ useSyncExternalStore: () => null }));
vi.mock("react-native", () => ({ PermissionsAndroid: { PERMISSIONS: {}, request: vi.fn() }, Platform: { OS: "android", Version: 35 } }));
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
  enqueuePhoneJobs: vi.fn(),
  forgetPhoneJob: vi.fn(),
  resumePhoneWork: vi.fn(),
  signInOnPhone: vi.fn(),
}));

describe("phone startup split", () => {
  beforeEach(() => {
    vi.resetModules();
    native.readState.mockReset().mockResolvedValue({ jobs: [], hold: null, sync: { running: false, problem: null, at: 0, waiting: 0, waitingBytes: 0 }, engine: null, signedIn: [], open: true, canOpen: true, files: 0, bytes: 0, syncedBytes: 0, root: "", archives: "", parts: "" });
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
