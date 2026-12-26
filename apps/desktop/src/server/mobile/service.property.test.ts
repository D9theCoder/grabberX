import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { getMobileStatus, startMobileIfEnabled, stopMobileGateway } from "@/server/mobile/service";
import { fileSandbox, put } from "@/test/kit";

const gate = vi.hoisted(() => ({ refusals: 0, tries: 0 }));
vi.mock("@/server/mobile/gateway", async (original) => ({
  ...(await original<typeof import("@/server/mobile/gateway")>()),
  startGateway: async () => {
    gate.tries += 1;
    if (gate.refusals-- > 0) throw Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
    return { port: 3211, close: async () => {} };
  },
}));
vi.mock("@/server/mobile/tls", async (original) => ({ ...(await original<typeof import("@/server/mobile/tls")>()), ensureMobileTls: async () => null }));

const box = fileSandbox();
const HOUR = 3_600_000;

const realTimeout = setTimeout;

/** Lets the timers that are due go, and what they started, which reads files, come to its end. */
async function pass(ms: number, tries = gate.tries): Promise<void> {
  vi.advanceTimersByTime(ms);
  for (let turn = 0; turn < 200 && gate.tries < tries; turn += 1) await new Promise((resolve) => realTimeout(resolve, 5));
  await new Promise((resolve) => realTimeout(resolve, 10));
}

describe("sharing with phones", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  holds("comes up by itself, however often its port was taken", [fc.nat(9)], async (refusals) => {
    Object.assign(gate, { refusals, tries: 0 });
    await put(box.home, "mobile.json", JSON.stringify({ enabled: true, autoOffAt: null }));
    await startMobileIfEnabled();
    for (let minute = 0; minute < refusals; minute += 1) await pass(60_000, gate.tries + 1);
    expect((await getMobileStatus()).running).toBe(true);
    expect(gate.tries).toBe(refusals + 1);
    await pass(HOUR);
    expect(gate.tries).toBe(refusals + 1);
    await stopMobileGateway();
  }, { runs: 12 });

  holds("is not brought back once it was turned off", [fc.integer({ min: 1, max: 5 })], async (before) => {
    Object.assign(gate, { refusals: before, tries: 0 });
    await put(box.home, "mobile.json", JSON.stringify({ enabled: true, autoOffAt: null }));
    await startMobileIfEnabled();
    await put(box.home, "mobile.json", JSON.stringify({ enabled: false, autoOffAt: null }));
    for (let minute = 0; minute < 8; minute += 1) await pass(60_000);
    expect([(await getMobileStatus()).running, gate.tries]).toEqual([false, 1]);
  }, { runs: 5 });
});
