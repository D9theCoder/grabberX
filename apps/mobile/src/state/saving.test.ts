import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavingStop } from "../../modules/phone-services";
import type { ThumbSnapshot } from "../core/thumb-engine";

const phone = vi.hoisted(() => ({
  stop: (_reason: SavingStop): void => {},
  power: (_saving: boolean): void => {},
  saving: false,
  unmetered: true,
  begin: vi.fn(() => true),
  end: vi.fn(),
  plan: vi.fn(),
  made: null as unknown,
  app: { currentState: "background" },
}));

vi.mock("react-native", () => ({ AppState: phone.app }));
vi.mock("../../modules/phone-services", () => ({
  beginSaving: phone.begin,
  tellSaving: vi.fn(),
  endSaving: phone.end,
  planSaving: phone.plan,
  onSavingStop: (listener: typeof phone.stop) => void (phone.stop = listener),
}));
vi.mock("../../modules/system", () => ({
  isCharging: () => true,
  isUnmetered: () => phone.unmetered,
  isPowerSaving: () => phone.saving,
  onPowerSaving: (listener: typeof phone.power) => void (phone.power = listener),
}));
vi.mock("./storage", async () => {
  const [{ DEFAULT_KEEP }, { NO_THUMBS }] = await Promise.all([import("../core/keep"), import("../core/thumb-engine")]);
  return {
    DEFAULT_PREFS: { keep: DEFAULT_KEEP, thumbs: NO_THUMBS, saveInBackground: true, pauseOnBatterySaver: true, onlyWhenCharging: false, onlyUnmetered: false },
  };
});
vi.mock("./saving-job", () => ({ makeEngines: async () => phone.made }));

type Saving = typeof import("./saving");
let saving: Saving;
let prefs: Parameters<Saving["setSaving"]>[0]["prefs"];

/** Engines that only note what they are told. */
function engines(first: Partial<ThumbSnapshot> = { working: true, done: 1, total: 9 }) {
  const thumbs = { ...{ done: 0, total: 0, failed: 0, working: false, waiting: null }, ...first };
  const told = { may: false, held: true, workers: 0, running: false };
  return {
    thumbs,
    told,
    set: {
      thumbs: {
        snapshot: () => thumbs,
        start: () => void (told.running = true),
        stop: async () => void (told.running = false),
        setForeground: (on: boolean) => void (told.may = on),
        setWorkers: (count: number) => void (told.workers = count),
        setBatterySaving: vi.fn(),
        setWants: vi.fn(),
        nudge: vi.fn(),
      },
      keep: {
        snapshot: () => ({ held: 0, wanted: 0, missing: 0, unavailable: 0, resting: 0, current: null, waiting: null }),
        start: vi.fn(),
        stop: async () => {},
        setHeld: (on: boolean) => void (told.held = on),
        setWorkers: vi.fn(),
        nudge: vi.fn(),
      },
    } as unknown as Parameters<Saving["runEngines"]>[0],
  };
}

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.resetModules();
  Object.assign(phone, { saving: false, unmetered: true, made: null });
  phone.app.currentState = "background";
  for (const mock of [phone.begin, phone.end, phone.plan]) mock.mockClear();
  phone.begin.mockReturnValue(true);
  saving = await import("./saving");
  const { DEFAULT_PREFS } = await import("./storage");
  prefs = { ...DEFAULT_PREFS, thumbs: { keepUp: true, saving: false } };
});
afterEach(() => void vi.useRealTimers());

describe("saving with the app off the screen", () => {
  it("goes on behind it until all is saved, and has Android look again later", async () => {
    const { set, told, thumbs } = engines();
    saving.setSaving({ paired: true, prefs });
    saving.setAppInFront(true);
    saving.runEngines(set);
    expect(told).toMatchObject({ may: true, held: false, running: true });
    expect(phone.plan).toHaveBeenLastCalledWith({ periodic: true, soon: false, charging: false });

    saving.setAppInFront(false);
    expect(phone.begin).toHaveBeenCalledTimes(1);
    expect(told).toMatchObject({ may: true, held: false });
    Object.assign(thumbs, { done: 9, working: false });
    vi.advanceTimersByTime(8000);
    expect(phone.end).toHaveBeenCalledTimes(1);
    expect(told).toMatchObject({ may: false, held: true });
  });

  it("stops as the app leaves when the switch is off, Android refuses, or nothing is left", () => {
    const { set, told, thumbs } = engines();
    saving.setSaving({ paired: true, prefs: { ...prefs!, saveInBackground: false } });
    saving.setAppInFront(true);
    saving.runEngines(set);
    saving.setAppInFront(false);
    expect(phone.begin).not.toHaveBeenCalled();
    expect(told).toMatchObject({ may: false, held: true });
    expect(phone.plan).toHaveBeenLastCalledWith({ periodic: false, soon: false, charging: false });

    saving.setSaving({ prefs });
    phone.begin.mockReturnValue(false);
    saving.setAppInFront(true);
    saving.setAppInFront(false);
    expect(told.may).toBe(false);

    phone.begin.mockClear();
    Object.assign(thumbs, { done: 9, working: false });
    saving.setAppInFront(true);
    saving.setAppInFront(false);
    expect(phone.begin).not.toHaveBeenCalled();
  });

  it("is over once the person presses Stop, until they open the app again", () => {
    const { set, told } = engines();
    saving.setSaving({ paired: true, prefs });
    saving.setAppInFront(true);
    saving.runEngines(set);
    saving.setAppInFront(false);
    phone.stop("person");
    expect(told.may).toBe(false);
    expect(phone.plan).toHaveBeenLastCalledWith({ periodic: false, soon: false, charging: false });
    saving.setAppInFront(true);
    expect(told.may).toBe(true);
    expect(phone.plan).toHaveBeenLastCalledWith({ periodic: true, soon: false, charging: false });
  });

  it("asks Android to go on once there is Wi-Fi when that is what it waits for", () => {
    const { set } = engines({ done: 1, total: 9, waiting: "unmetered" });
    saving.setSaving({ paired: true, prefs });
    saving.setAppInFront(true);
    saving.runEngines(set);
    saving.setAppInFront(false);
    expect(phone.begin).not.toHaveBeenCalled();
    expect(phone.plan).toHaveBeenLastCalledWith({ periodic: true, soon: true, charging: false });
  });

  it("saves as many at once as both the person and the PC allow", () => {
    const { set, told } = engines();
    saving.setSaving({ paired: true, prefs: { ...prefs!, keep: { ...prefs!.keep, workers: 128 } } });
    saving.runEngines(set);
    expect(told.workers).toBe(32);
    saving.setPcTransfers(128);
    expect(told.workers).toBe(128);
  });

  it("waits in Battery Saver as it comes and goes", () => {
    const { set, told } = engines();
    saving.setSaving({ paired: true, prefs });
    saving.setAppInFront(true);
    saving.runEngines(set);
    phone.saving = true;
    phone.power(true);
    expect(told.held).toBe(true);
    phone.saving = false;
    phone.power(false);
    expect(told.held).toBe(false);
  });
});

describe("a job with the app closed", () => {
  it("makes engines of its own, saves what is left without mobile data, and stops them", async () => {
    const { set, told, thumbs } = engines();
    phone.made = set;
    saving.setSaving({ paired: true, prefs });
    const job = saving.runSavingTask({ kind: "job" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(told).toMatchObject({ running: true, may: true });
    phone.unmetered = false;
    expect(saving.savingBlockedBy()).toBe("unmetered");
    Object.assign(thumbs, { done: 9, working: false });
    await vi.advanceTimersByTimeAsync(8000);
    await job;
    expect(told).toMatchObject({ running: false });
    expect(saving.savingBlockedBy()).toBeNull();
  });

  it("gives way to the app as it opens, whose engines it leaves alone", async () => {
    const own = engines();
    const app = engines();
    phone.made = own.set;
    saving.setSaving({ paired: true, prefs });
    const job = saving.runSavingTask({ kind: "job" });
    await vi.advanceTimersByTimeAsync(3000);
    saving.setAppInFront(true);
    await saving.takeOver();
    expect(own.told.running).toBe(false);
    saving.runEngines(app.set);
    await vi.advanceTimersByTimeAsync(2000);
    await job;
    expect(app.told).toMatchObject({ running: true, may: true });
  });

  it("asks for another soon when its time runs out with files still coming", async () => {
    phone.made = engines().set;
    saving.setSaving({ paired: true, prefs });
    const job = saving.runSavingTask({ kind: "job" });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await job;
    expect(phone.plan).toHaveBeenLastCalledWith({ periodic: true, soon: true, charging: false });
  });

  it("only wakes the app's own engines when they are there", async () => {
    const { set, told, thumbs } = engines({ done: 9, total: 9 });
    const refresh = vi.fn(async () => {});
    saving.setSaving({ paired: true, prefs });
    saving.runEngines(set);
    saving.setLibraryRefresh(refresh);
    expect(told.may).toBe(false);
    const job = saving.runSavingTask({ kind: "job" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(told.may).toBe(true);
    Object.assign(thumbs, { working: false });
    await vi.advanceTimersByTimeAsync(8000);
    await job;
    expect(told).toMatchObject({ running: true, may: false });
  });
});
