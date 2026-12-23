import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import {
  authorizeSession,
  createDevice,
  DEVICE_PERMISSIONS,
  deviceAccess,
  DeviceLimitError,
  driveKeyMatch,
  IDLE_LIMIT_MS,
  listDevices,
  MAX_DEVICES,
  renameDevice,
  revokeAllDevices,
  revokeDevice,
  revokeSession,
  setDevicePermission,
} from "@/server/mobile/devices";
import { consumePairingToken, createPairingToken, MAX_OPEN_TOKENS, openPairingTokens, PAIRING_TTL_MS, resetPairingState } from "@/server/mobile/pairing";
import { fileSandbox } from "@/test/kit";

const box = fileSandbox();
let homes = 0;
const DAY = 24 * 3600_000;

describe("paired phones", () => {
  const pick = fc.nat(30);
  const step = fc.oneof(
    { weight: 3, arbitrary: fc.record({ do: fc.constant("pair" as const), count: fc.constantFrom(1, 1, 1, 9), secure: fc.boolean(), key: fc.boolean() }) },
    { weight: 4, arbitrary: fc.record({ do: fc.constant("switch" as const), pick, permission: fc.constantFrom(...DEVICE_PERMISSIONS), on: fc.boolean() }) },
    { weight: 4, arbitrary: fc.record({ do: fc.constant("ask" as const), pick, secure: fc.boolean() }) },
    { weight: 4, arbitrary: fc.record({ do: fc.constant("wait" as const), ms: fc.constantFrom(1000, DAY, IDLE_LIMIT_MS - 1000, IDLE_LIMIT_MS + 1000) }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant("revoke" as const), pick }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant("log out" as const), pick }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant("rename" as const), pick, label: fc.constantFrom("My phone", "  Spare ", "   ", "") }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant("restart" as const) }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant("revoke all" as const), really: fc.nat(3).map((n) => n === 0) }) },
  );
  interface Phone {
    id: string;
    token: string;
    label: string;
    secure: boolean;
    key: string | null;
    may: Set<string>;
    seen: number;
    paired: boolean;
  }

  holds("each may what the user switched on for it, over the connection it paired on, until it is signed out or long unused", [fc.array(step, { minLength: 4, maxLength: 30 })], async (steps) => {
    const home = join(box.root, `phones-${++homes}`);
    await mkdir(home);
    process.env.GATHER_HOME = home;
    const file = join(home, "devices.json");
    const phones: Phone[] = [];
    let now = Date.now();
    const paired = () => phones.filter((phone) => phone.paired);

    for (const what of steps) {
      const phone = "pick" in what ? phones[what.pick % Math.max(1, phones.length)] : undefined;
      if (what.do === "pair") {
        for (let n = 0; n < what.count; n += 1) {
          const key = what.key ? `key-${phones.length}` : undefined;
          const made = createDevice({ userAgent: "grabberX (Android)", ip: "192.168.1.20", secure: what.secure, driveKey: key, now: new Date(now) });
          if (paired().length >= MAX_DEVICES) await expect(made).rejects.toBeInstanceOf(DeviceLimitError);
          else {
            const { token, device } = await made;
            expect(device.secure).toBe(what.secure);
            phones.push({ id: device.id, token, label: "Android", secure: what.secure, key: key ?? null, may: new Set(), seen: now, paired: true });
          }
        }
      } else if (what.do === "wait") now += what.ms;
      else if (what.do === "restart") {
        // Saves what the last requests left to save, and then only the file is left.
        for (const first of paired().slice(0, 1)) await renameDevice(first.id, first.label);
        delete (globalThis as Record<symbol, unknown>)[Symbol.for("gather.mobile.devices")];
      } else if (what.do === "revoke all") {
        if (!what.really) continue;
        expect(await revokeAllDevices()).toBe(paired().length);
        for (const each of phones) each.paired = false;
      } else if (phone && what.do === "switch") {
        expect(await setDevicePermission(phone.id, what.permission, what.on)).toBe(phone.paired);
        phone.may[what.on ? "add" : "delete"](what.permission);
      } else if (phone && what.do === "ask") {
        const fine = phone.paired && (what.secure || !phone.secure) && now - phone.seen <= IDLE_LIMIT_MS;
        expect(authorizeSession(phone.token, "192.168.1.21", what.secure, now), "let in").toBe(fine);
        if (fine) phone.seen = now;
      } else if (phone && what.do === "revoke") {
        expect(await revokeDevice(phone.id)).toBe(phone.paired);
        phone.paired = false;
      } else if (phone && what.do === "log out") {
        expect(await revokeSession(phone.token)).toBe(phone.paired);
        phone.paired = false;
      } else if (phone && what.do === "rename") {
        const label = what.label.trim();
        expect(await renameDevice(phone.id, what.label)).toBe(phone.paired && label !== "");
        if (label) phone.label = label;
      }

      const listed = listDevices(now);
      const shown = (id: string, label: string, expired: boolean) => `${id} ${label} ${expired}`;
      expect(listed.map((device) => shown(device.id, device.label, device.expired)).sort()).toEqual(
        paired().map((each) => shown(each.id, each.label, now - each.seen > IDLE_LIMIT_MS)).sort(),
      );
      expect(JSON.stringify(listed)).not.toMatch(/tokenHash|key-\d/);
      for (const each of phones) {
        const may = DEVICE_PERMISSIONS.filter((permission) => deviceAccess(each.token)[permission]);
        expect(may).toEqual(DEVICE_PERMISSIONS.filter((permission) => each.paired && each.may.has(permission)));
        const drive = !may.includes("canUseDrive") ? "forbidden" : each.secure && each.key ? "pinned" : "unbound";
        expect(driveKeyMatch(each.token, each.key ?? "key-x")).toBe(drive);
        expect(driveKeyMatch(each.token, "another key")).toBe(drive === "pinned" ? "other" : drive);
      }
      for (const wrong of [null, "", "x".repeat(43), ...phones.slice(0, 1).map((each) => `${each.token}x`)]) {
        expect(authorizeSession(wrong, undefined, true, now)).toBe(false);
        expect(Object.values(deviceAccess(wrong))).not.toContain(true);
      }
    }
    const saved = await readFile(file, "utf8").catch(() => "");
    for (const each of phones) expect(saved.includes(each.token), "a session in the file").toBe(false);
  }, { runs: 60 });
});

describe("pairing codes", () => {
  const step = fc.oneof(
    { weight: 3, arbitrary: fc.record({ do: fc.constant("make" as const) }) },
    { weight: 4, arbitrary: fc.record({ do: fc.constant("enter" as const), back: fc.nat(6), from: fc.nat(3) }) },
    { weight: 5, arbitrary: fc.record({ do: fc.constant("guess" as const), times: fc.constantFrom(1, 2, 5, 40), from: fc.nat(3), everyone: fc.boolean(), code: fc.constantFrom<unknown>("a".repeat(26), "", "A".repeat(26), `${"a".repeat(25)}1`, null, 5, {}) }) },
    { weight: 3, arbitrary: fc.record({ do: fc.constant("wait" as const), ms: fc.constantFrom(1, 1000, 30_000, 60_001, PAIRING_TTL_MS - 1000, PAIRING_TTL_MS, 600_000) }) },
  );

  holds("the newest five work once, within five minutes, whatever is guessed meanwhile, and guesses are few", [fc.array(step, { minLength: 3, maxLength: 40 })], (steps) => {
    resetPairingState();
    let now = 1_800_000_000_000;
    let open: { token: string; until: number }[] = [];
    const all: string[] = [];
    const guesses: { from: string; at: number }[] = [];
    const since = (ms: number, from?: string) => guesses.filter((guess) => now - guess.at <= ms && (from === undefined || guess.from === from)).length;
    const wrong = (code: unknown, from: string) => {
      const answer = consumePairingToken(code, from, now);
      if (answer.ok) throw new Error("a wrong code was taken");
      if (answer.reason === "invalid") {
        guesses.push({ from, at: now });
        expect(since(60_000, from), "guesses of one address in a minute").toBeLessThan(10);
        expect(since(60_000), "guesses in a minute").toBeLessThanOrEqual(60);
      } else {
        expect(since(660_000, from) >= 5 || since(60_000) >= 30, "held back for nothing").toBe(true);
        expect(answer.retryAfterSeconds).toBeGreaterThan(0);
        expect(answer.retryAfterSeconds).toBeLessThanOrEqual(600);
      }
    };
    for (const what of steps) {
      open = open.filter((code) => code.until > now);
      if (what.do === "make") {
        const { token, expiresAt } = createPairingToken(now);
        expect(token).toMatch(/^[a-z2-7]{26}$/);
        expect(all).not.toContain(token);
        expect(expiresAt).toBe(now + PAIRING_TTL_MS);
        all.push(token);
        open = [...open, { token, until: expiresAt }].slice(-MAX_OPEN_TOKENS);
      } else if (what.do === "enter") {
        const token = all.at(-1 - what.back);
        if (!token) continue;
        const from = `10.0.0.${what.from}`;
        if (open.some((code) => code.token === token)) {
          expect(consumePairingToken(token, from, now)).toEqual({ ok: true });
          open = open.filter((code) => code.token !== token);
        } else wrong(token, from);
      } else if (what.do === "guess") {
        for (let n = 0; n < what.times; n += 1) wrong(what.code, what.everyone ? `10.1.${guesses.length}.${n}` : `10.0.0.${what.from}`);
      } else now += what.ms;
      expect(openPairingTokens(now)).toBe(open.filter((code) => code.until > now).length);
    }
  }, { runs: 300 });
});
