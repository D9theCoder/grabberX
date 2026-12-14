import { describe, expect, it, vi } from "vitest";
import { SyncEngine } from "./sync-engine";
import type { SyncStore } from "./sync-engine";

const store: SyncStore = {
  list: () => [],
  size: () => 0,
  transfer: async () => 0,
  rename: () => {},
  remove: () => {},
  uri: (folder, name) => `file:///${folder}/${name}`,
  freeBytes: () => 0,
};

describe("stopping while the PC doesn't answer", () => {
  it("doesn't wait for the plan, so unpairing can delete what was saved at once", async () => {
    const onPlanChanged = vi.fn();
    const plan = vi.fn(() => new Promise<never>(() => {}));
    const engine = new SyncEngine({
      session: { baseUrl: "http://pc:3211", token: "t" },
      store,
      pc: { plan, probe: async () => ({ status: 200, bytes: 0 }) },
      onPlanChanged,
      onRevoked: () => {},
    });
    engine.start();
    await vi.waitFor(() => expect(plan).toHaveBeenCalled());

    await engine.stop();
    expect(onPlanChanged).not.toHaveBeenCalled();
  });
});
