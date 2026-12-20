import { afterEach, describe, expect, it } from "vitest";
import {
  consumePairingToken,
  createPairingToken,
  MAX_OPEN_TOKENS,
  openPairingTokens,
  PAIRING_TTL_MS,
  resetPairingState,
} from "@/server/mobile/pairing";

const T0 = 1_800_000_000_000;
const WRONG = "a".repeat(26);
const fail = (ip: string, times: number) => {
  for (let i = 0; i < times; i += 1) consumePairingToken(WRONG, ip, T0 + i);
};

afterEach(() => resetPairingState());

describe("createPairingToken", () => {
  it("makes a different 26 character lowercase base32 token every time, expiring in five minutes", () => {
    const { token, expiresAt } = createPairingToken(T0);
    expect(token).toMatch(/^[a-z2-7]{26}$/);
    expect(expiresAt).toBe(T0 + PAIRING_TTL_MS);
    expect(new Set(Array.from({ length: 200 }, () => createPairingToken(T0).token)).size).toBe(200);
  });

  it("keeps at most five open tokens by dropping the oldest", () => {
    const first = createPairingToken(T0).token;
    for (let i = 0; i < MAX_OPEN_TOKENS; i += 1) createPairingToken(T0);
    expect(openPairingTokens(T0)).toBe(MAX_OPEN_TOKENS);
    expect(consumePairingToken(first, "10.0.0.1", T0).ok).toBe(false);
  });
});

describe("consumePairingToken", () => {
  const invalid = { ok: false, reason: "invalid" };

  it("accepts a fresh token once, and not after five minutes", () => {
    const { token } = createPairingToken(T0);
    expect(consumePairingToken(token, "10.0.0.2", T0 + 1000)).toEqual({ ok: true });
    expect(consumePairingToken(token, "10.0.0.2", T0 + 2000)).toEqual(invalid);
    expect(consumePairingToken(createPairingToken(T0).token, "10.0.0.3", T0 + PAIRING_TTL_MS)).toEqual(invalid);
  });

  it("refuses malformed input without throwing", () => {
    const inputs = [undefined, null, 5, {}, "", "short", "A".repeat(26), "a".repeat(27), "a".repeat(25) + "1"];
    inputs.forEach((bad, index) => expect(consumePairingToken(bad, `10.0.1.${index}`, T0)).toEqual(invalid));
  });

  it("blocks an address's wrong codes after five failures, and still takes a valid token from it", () => {
    const { token } = createPairingToken(T0);
    fail("10.0.0.5", 5);
    const blocked = consumePairingToken(WRONG, "10.0.0.5", T0 + 10);
    expect(blocked).toMatchObject({ ok: false, reason: "limited" });
    expect((blocked as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(500);
    // Behind Tailscale Serve every phone is 127.0.0.1, so a blocked address must not shut out the real one.
    expect(consumePairingToken(token, "10.0.0.5", T0 + 20)).toEqual({ ok: true });
  });

  it("lets the address try again after the block ends", () => {
    fail("10.0.0.7", 5);
    const later = T0 + 11 * 60_000;
    expect(consumePairingToken(WRONG, "10.0.0.7", later)).toEqual(invalid);
  });

  it("slows everyone's wrong codes after thirty failures in a minute, but never a valid token", () => {
    for (let i = 0; i < 30; i += 1) consumePairingToken(WRONG, `10.1.0.${i}`, T0 + i);
    expect(consumePairingToken(WRONG, "10.2.0.1", T0 + 100)).toMatchObject({ ok: false, reason: "limited" });
    const { token } = createPairingToken(T0 + 100);
    expect(consumePairingToken(token, "10.2.0.1", T0 + 200)).toEqual({ ok: true });
    // The global count is kept going by junk, and the real phone still pairs.
    for (let i = 0; i < 30; i += 1) consumePairingToken(WRONG, `10.3.0.${i}`, T0 + 300 + i);
    expect(consumePairingToken(createPairingToken(T0 + 400).token, "10.2.0.2", T0 + 400)).toEqual({ ok: true });
    expect(consumePairingToken(WRONG, "10.2.0.3", T0 + 61_000)).toEqual(invalid);
  });
});
