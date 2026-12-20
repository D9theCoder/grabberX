import { beforeEach, expect, it, vi } from "vitest";

const phone = { steady: 1_000_000 as number | null, status: "ready", answer: "ok" };
const listeners: ((state: string) => void)[] = [];
const change = (state: string) => listeners.forEach((listener) => listener(state));

vi.mock("react-native", () => ({ AppState: { addEventListener: (_: string, listener: (state: string) => void) => void listeners.push(listener) } }));
vi.mock("../../modules/phone-services", () => ({
  authenticate: async () => phone.answer,
  elapsedRealtime: () => phone.steady,
  hideInRecents: () => {},
  lockStatus: () => phone.status,
  readChoices: () => ({ lock: "on", lockAfter: "60" }),
  setChoice: () => {},
}));

const { confirmOwner, isLocked, lockEnabled, setLock, setLockAfter, unlock } = await import("./app-lock");

const awayFor = (ms: number) => {
  change("background");
  phone.steady = phone.steady! + ms;
  change("active");
};

beforeEach(async () => {
  Object.assign(phone, { steady: 1_000_000, status: "ready", answer: "ok" });
  setLock(true);
  setLockAfter("60");
  await unlock();
});

it("starts covered, and opens only for the owner", async () => {
  vi.resetModules();
  const fresh = await import("./app-lock");
  expect(fresh.isLocked()).toBe(true);
  phone.answer = "cancelled";
  await fresh.unlock();
  expect(fresh.isLocked()).toBe(true);
  phone.answer = "ok";
  await fresh.unlock();
  expect(fresh.isLocked()).toBe(false);
});

it("covers itself once it was away for the chosen time, not before", () => {
  awayFor(59_000);
  expect(isLocked()).toBe(false);
  awayFor(60_000);
  expect(isLocked()).toBe(true);
});

it("lets a quick trip away come back open when it locks right away", () => {
  setLockAfter("0");
  awayFor(4000);
  expect(isLocked()).toBe(false);
  awayFor(5000);
  expect(isLocked()).toBe(true);
});

it("locks when the time away can't be told", () => {
  awayFor(-1000);
  expect(isLocked()).toBe(true);
});

it("doesn't take its own question for being away", async () => {
  const asked = confirmOwner("Turn on the lock");
  awayFor(120_000);
  await asked;
  expect(isLocked()).toBe(false);
});

it("turns itself off on a phone that has nothing left to ask with", async () => {
  awayFor(120_000);
  phone.status = "none";
  expect(await unlock()).toBe("gone");
  expect(lockEnabled()).toBe(false);
  expect(isLocked()).toBe(false);
});
