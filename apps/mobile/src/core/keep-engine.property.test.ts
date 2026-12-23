import { afterEach, beforeEach, vi } from "vitest";
import type { OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fileKey, PART_SUFFIX } from "./file-key";
import type { KeepReason, KeepWanted } from "./keep";
import { KeepEngine, MISSING_GRACE_MS } from "./keep-engine";
import type { CopyProbe, KeepSource, KeepStore } from "./keep-engine";

const MINUTE = 60_000;
const WHOLE = 1000;
/** How long the PC takes to say whether it has a smaller copy. */
const PROBE_MS = 200;
const FILES: OfflineIndexFile[] = [1, 2, 3, 4].map((n) => ({
  id: `a/${n}_1.jpg`, account: "a", folder: "", filename: `${n}_1.jpg`, kind: "image", size: WHOLE, mtime: 0, v: "v1",
}));
const KEYS = FILES.map((file) => fileKey(file));
const REASONS: KeepReason[] = ["pinned", "favorite", "account", "opened"];

type Making = "ready" | "preparing" | "refused" | "error";
type Step =
  | { do: "want"; files: { at: number; reason: KeepReason; small: boolean }[]; letGo: boolean }
  | { do: "delete"; at: number }
  | { do: "clear"; stop: boolean; butOpened: boolean; alsoKeep: number }
  | { do: "forgetOpened" }
  | { do: "nudge" }
  | { do: "pause"; on: boolean }
  | { do: "restart"; onlyAdds: boolean; listed: boolean }
  | { do: "wait"; ms: number }
  | { do: "pc"; on: boolean }
  | { do: "drive"; on: boolean }
  | { do: "pcMakes"; state: Making }
  | { do: "pcMakesAgain"; at: number }
  | { do: "cutOff"; times: number };

const at = fc.nat({ max: FILES.length - 1 });
const wanted = fc.uniqueArray(fc.record({ at, reason: fc.constantFrom(...REASONS), small: fc.boolean() }), { selector: (item) => item.at, maxLength: FILES.length });
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: fc.constant("want" as const), files: wanted, letGo: fc.boolean() }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant("wait" as const), ms: fc.constantFrom(300, 700, 1500, 5000, MINUTE, 35 * MINUTE, MISSING_GRACE_MS + MINUTE) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("delete" as const), at }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("clear" as const), stop: fc.boolean(), butOpened: fc.boolean(), alsoKeep: at }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("forgetOpened" as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("nudge" as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("pause" as const), on: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("restart" as const), onlyAdds: fc.boolean(), listed: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("pc" as const), on: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("drive" as const), on: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("pcMakes" as const), state: fc.constantFrom<Making>("ready", "ready", "preparing", "refused", "error") }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("pcMakesAgain" as const), at }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("cutOff" as const), times: fc.integer({ min: 1, max: 3 }) }) },
);

const small = (at: number): Step => ({ do: "want", files: [{ at, reason: "pinned", small: true }], letGo: false });

const wholeName = /^([0-9a-f]{16})\.(\d+)(?:\.(\w+))?$/;

/** The phone's disk, the PC and Google Drive around one engine, and what the person asked for so far. */
function world(workers: number) {
  const pc = { on: true, drive: false, state: "ready" as Making, version: FILES.map(() => 0), cuts: 0 };
  /** What is on the disk: its size, and which files its bytes are from. Who writes one goes on with it after it is removed, as on Android. */
  interface Stored { size: number; from: Set<string> }
  const disk = new Map<string, Stored>();
  const note: { text: string | null } = { text: null };
  const busy = new Map<string, Stored>();
  const fromDrive = new Set<string>();
  /** Drive's provider can't be stopped: the engine doesn't wait for it, and it may still write much later. */
  const abandonDrive = () => {
    for (const name of fromDrive) busy.delete(name);
    fromDrive.clear();
  };
  const wrong: string[] = [];
  let list: KeepWanted[] = [];
  /** The engine has a list; before that nothing may go. */
  let listed = false;
  let paused = false;
  let onlyAdds = false;
  const reason = new Map<string, KeepReason>();
  const droppedAt = new Map<string, number>();
  const letGo = new Set<string>();
  /** Keys that Clear may take at this moment. */
  let clearing = new Set<string>();

  const copyBytes = (index: number) => 300 + 7 * pc.version[index]!;
  const wholeOf = (key: string) => [...disk.keys()].filter((name) => wholeName.exec(name)?.[1] === key);
  const inList = (key: string) => list.some(({ file }) => fileKey(file) === key);
  const pause = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => (clearTimeout(timer), reject(new Error("aborted"))), { once: true });
    });

  /** The file `name` that is written from now on. */
  function opened(name: string): Stored {
    const [key = "", ...rest] = name.slice(0, -PART_SUFFIX.length).split(".");
    const quality = rest.find((part) => /^[a-z]/.test(part)) ?? "original";
    if (paused) wrong.push(`${name} was fetched while paused`);
    if (busy.has(name)) wrong.push(`${name} was fetched twice at once`);
    if (busy.size >= workers) wrong.push("more files at once than asked for");
    if (!inList(key)) wrong.push(`${name} was fetched though nobody wants it`);
    if (wholeOf(key).some((held) => (wholeName.exec(held)![3] ?? "original") === quality)) wrong.push(`${name} was fetched again`);
    const file = disk.get(name) ?? { size: 0, from: new Set() };
    disk.set(name, file);
    busy.set(name, file);
    return file;
  }

  const store: KeepStore = {
    list: () => [...disk.keys()],
    size: (name) => disk.get(name)?.size ?? 0,
    uri: (name) => name,
    freeBytes: () => 1024 ** 4,
    readNotes: () => note.text,
    writeNotes: (text) => void (note.text = text),
    async transfer(name, uri, _headers, signal) {
      const file = opened(name);
      try {
        const [kind, index] = uri.split("/") as [string, string];
        const total = kind === "copy" ? copyBytes(Number(index)) : WHOLE;
        const from = kind === "copy" ? `${uri} no. ${pc.version[Number(index)]}` : uri;
        if (file.size === total) return total;
        if (file.size > total) {
          disk.delete(name);
          throw new Error("another file");
        }
        const cut = pc.cuts > 0;
        if (cut) pc.cuts -= 1;
        const half = file.size + Math.ceil((total - file.size) / 2);
        await pause(500, signal);
        Object.assign(file, { size: half, from: new Set([...file.from, from]) });
        if (cut || !pc.on) throw new Error("cut off");
        await pause(500, signal);
        file.size = total;
        return total;
      } finally {
        busy.delete(name);
      }
    },
    async copyFrom(uri, name) {
      const file = opened(name);
      fromDrive.add(name);
      await pause(1000);
      Object.assign(file, { size: WHOLE, from: new Set([...file.from, uri.replace("drive", "whole")]) });
      if (busy.get(name) === file) {
        busy.delete(name);
        fromDrive.delete(name);
      }
      return WHOLE;
    },
    rename(name, to) {
      const held = disk.get(name)!;
      if (held.from.size !== 1 || held.size !== Number(wholeName.exec(to)?.[2])) wrong.push(`${to} is put together from ${[...held.from].join(" and ")}`);
      disk.delete(name);
      disk.set(to, held);
    },
    remove(name) {
      const key = wholeName.exec(name)?.[1];
      if (key && disk.has(name)) {
        const other = wholeOf(key).length > 1;
        const over = !inList(key) && (letGo.has(key) || Date.now() - (droppedAt.get(key) ?? Infinity) >= MISSING_GRACE_MS);
        if (!other && !clearing.has(key) && (!listed || onlyAdds || !over)) wrong.push(`${name} was deleted though it is kept`);
      }
      disk.delete(name);
    },
  };

  const sourceOf = (file: OfflineIndexFile, quality: OfflineQuality): KeepSource => {
    const index = FILES.indexOf(file);
    if (pc.on) return { kind: quality === "original" ? "url" : "copy", uri: `${quality === "original" ? "whole" : "copy"}/${index}`, headers: {} };
    return pc.drive && quality === "original" ? { kind: "content", uri: `drive/${index}` } : null;
  };
  const probe = async (uri: string): Promise<CopyProbe> => {
    await pause(PROBE_MS);
    if (!pc.on) throw new Error("away");
    if (pc.state === "error") return { state: null, bytes: 0, status: 500 };
    return { state: pc.state, bytes: pc.state === "ready" ? copyBytes(Number(uri.split("/")[1])) : 0, status: 200 };
  };
  const make = () => {
    const made = new KeepEngine({ store, sourceOf, probe, onlyAdds, now: () => Date.now() });
    made.setWorkers(workers);
    made.load();
    made.start();
    return made;
  };
  let engine = make();

  function want(next: KeepWanted[], released: boolean): void {
    const keys = new Set(next.map(({ file }) => fileKey(file)));
    const gone = released ? list.map(({ file }) => fileKey(file)).filter((key) => !keys.has(key)) : [];
    for (const key of KEYS) {
      if (keys.has(key)) {
        droppedAt.delete(key);
        letGo.delete(key);
      } else if (!droppedAt.has(key)) droppedAt.set(key, Date.now());
    }
    for (const key of gone) letGo.add(key);
    for (const item of next) reason.set(fileKey(item.file), item.reason);
    list = next;
    listed = true;
    engine.setWanted(next, gone);
  }

  /** The changed choices reach the engine a moment later, as in the app. */
  const chooseWithout = (keys: Set<string>) => {
    for (const key of keys) {
      letGo.add(key);
      if (!droppedAt.has(key)) droppedAt.set(key, Date.now());
    }
    list = list.filter(({ file }) => !keys.has(fileKey(file)));
  };

  /** Days go by with the app closed or asleep, which spares the test every look the engine would take in them. */
  async function wait(ms: number): Promise<void> {
    if (ms < MISSING_GRACE_MS) return void (await vi.advanceTimersByTimeAsync(ms));
    vi.setSystemTime(Date.now() + ms);
    engine.nudge();
    await vi.advanceTimersByTimeAsync(MINUTE);
  }

  async function take(next: Step): Promise<void> {
    if (next.do === "want") want(next.files.map((item) => ({ file: FILES[item.at]!, reason: item.reason, quality: item.small ? "compact" : "original" })), next.letGo);
    else if (next.do === "wait") await wait(next.ms);
    else if (next.do === "delete") {
      const file = FILES[next.at]!;
      chooseWithout(new Set([fileKey(file)]));
      engine.release([file]);
      if (listed) want(list, false);
      letGo.add(fileKey(file));
    } else if ((next.do === "clear" || next.do === "forgetOpened") && (!listed || onlyAdds)) {
      // Nothing can be pressed before the library is there, or while a job saves with the app closed.
    } else if (next.do === "clear") {
      abandonDrive();
      const spared = (key: string) => (next.butOpened && reason.get(key) === "opened") || (next.stop && key === KEYS[next.alsoKeep] && inList(key));
      const goes = new Set(KEYS.filter((key) => !spared(key)));
      if (next.stop) chooseWithout(new Set([...goes].filter(inList)));
      clearing = goes;
      engine.clear(next.stop, next.butOpened ? "opened" : undefined, (file) => fileKey(file) === KEYS[next.alsoKeep]);
      clearing = new Set();
      for (const key of goes) if (wholeOf(key).length > 0) wrong.push(`${key} is still there after Clear`);
    } else if (next.do === "forgetOpened") {
      chooseWithout(new Set(KEYS.filter((key) => reason.get(key) === "opened")));
      engine.forget("opened");
    } else if (next.do === "nudge") engine.nudge();
    else if (next.do === "pause") {
      if (next.on && !paused) abandonDrive();
      engine.setHeld((paused = next.on));
    } else if (next.do === "restart") {
      abandonDrive();
      const stopped = engine.stop();
      await vi.advanceTimersByTimeAsync(PROBE_MS);
      await stopped;
      ({ onlyAdds } = next);
      paused = false;
      listed = false;
      // Only of a file noted as missing is it still known why it was kept, until the list says it again.
      for (const key of KEYS) if (!note.text?.includes(key)) reason.delete(key);
      engine = make();
      if (next.listed) want(list, false);
    } else if (next.do === "pc") pc.on = next.on;
    else if (next.do === "drive") pc.drive = next.on;
    else if (next.do === "pcMakes") pc.state = next.state;
    else if (next.do === "pcMakesAgain") pc.version[next.at]! += 1;
    else pc.cuts = next.times;
    await vi.advanceTimersByTimeAsync(0);
  }

  /** With the PC there and nothing in the way, what is held becomes what is wanted. */
  async function settle(): Promise<void> {
    await take({ do: "restart", onlyAdds: false, listed: true });
    Object.assign(pc, { on: true, state: "ready", cuts: 0 });
    for (let look = 0; look < 3; look++) {
      await vi.advanceTimersByTimeAsync(31 * MINUTE);
      engine.nudge();
    }
    await vi.advanceTimersByTimeAsync(MINUTE);
    const names = [...disk.keys()].sort();
    for (const { file, quality } of list) {
      const index = FILES.indexOf(file);
      const suffix = quality === "original" ? `${WHOLE}` : `${copyBytes(index)}.${quality}`;
      const held = names.filter((name) => name.startsWith(KEYS[index]!));
      const right = quality === "original" ? held.length === 1 && held[0] === `${KEYS[index]}.${suffix}` : held.length === 1 && held[0]!.endsWith(`.${quality}`);
      if (!right) wrong.push(`${KEYS[index]} should be there once as ${suffix}, and is ${held.join(" and ") || "not"}`);
    }
    const parts = names.filter((name) => name.endsWith(PART_SUFFIX));
    if (parts.length > 0) wrong.push(`${parts.join(" and ")} are left over`);
    const { held, bytes, missing, waiting, current } = engine.snapshot();
    const size = [...disk.values()].reduce((sum, item) => sum + item.size, 0);
    if (held !== names.length || bytes !== size || missing !== 0 || waiting !== null || current !== null) wrong.push("what it says it holds isn't what is there");

    // Past their time, the files nobody wants are gone as well.
    await wait(MISSING_GRACE_MS + MINUTE);
    const extra = [...disk.keys()].filter((name) => !inList(name.slice(0, 16)));
    if (extra.length > 0 || note.text !== null) wrong.push(`${extra.join(" and ") || "a note"} stays for good`);
    const stopped = engine.stop();
    await vi.advanceTimersByTimeAsync(PROBE_MS);
    await stopped;
  }

  return { take, settle, wrong };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const found: [Step[], number][] = [
  // The PC made the copy again halfway: the rest of the new one was put behind the start of the old one.
  [[small(3), { do: "wait", ms: 700 }, { do: "pcMakesAgain", at: 3 }], 1],
  // A file on its way as it left the list forgot why it was kept, and "all but the opened ones" took it.
  [[{ do: "want", files: [{ at: 0, reason: "opened", small: false }], letGo: false }, { do: "want", files: [], letGo: false }, { do: "wait", ms: 5000 }, { do: "clear", stop: false, butOpened: true, alsoKeep: 0 }], 1],
  // The half of the old copy stayed beside the whole new one.
  [[small(0), { do: "wait", ms: 300 }, { do: "pcMakesAgain", at: 0 }, { do: "restart", onlyAdds: true, listed: true }, { do: "wait", ms: 1500 }], 1],
];

holds(
  "kept files are never lost, mixed up or fetched twice, and in the end the phone holds what was asked for",
  [fc.array(step, { maxLength: 25, size: "max" }), fc.integer({ min: 1, max: 3 })],
  async (steps, workers) => {
    const { take, settle, wrong } = world(workers);
    for (const next of steps) {
      await take(next);
      if (wrong.length > 0) throw new Error(wrong[0]);
    }
    await settle();
    if (wrong.length > 0) throw new Error(wrong[0]);
  },
  {
    runs: 1000,
    examples: found,
  },
);
