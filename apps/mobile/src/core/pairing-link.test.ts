import { describe, expect, it } from "vitest";
import { looksLikePairingLink, needsSecurePairing, pair, parsePairingLink } from "./api";

const TOKEN = "abcdefghijklmnopqrstuvwxy2";
// SHA-256, base64url: 43 characters, both cases, "-" and "_".
const PIN = "Ab-_0123456789abcdefghijklmnopqrstuvwxyzABC";

describe("parsePairingLink", () => {
  it("reads the PC's link, with the pin of its certificate", () => {
    expect(parsePairingLink(`  https://192.168.1.10:3211/m/pair#${TOKEN}.${PIN}\n`)).toEqual({
      ok: true,
      baseUrl: "https://192.168.1.10:3211",
      token: TOKEN,
      pin: PIN,
    });
  });

  it("keeps the pin's case, which the code's isn't", () => {
    expect(parsePairingLink(`https://100.101.102.103:3211/m/pair#${TOKEN.toUpperCase()}.${PIN}`)).toMatchObject({ token: TOKEN, pin: PIN });
  });

  it("needs no pin for a Tailscale Serve address, whose certificate Android trusts", () => {
    expect(parsePairingLink(`https://pc.tail1234.ts.net/m/pair#${TOKEN}`)).toMatchObject({ ok: true, baseUrl: "https://pc.tail1234.ts.net", pin: null });
  });

  it("asks for a newer PC for a plain HTTP code, or an https one with no pin", () => {
    for (const text of [`http://192.168.1.10:3211/m/pair#${TOKEN}`, `https://192.168.1.10:3211/m/pair#${TOKEN}`, `http://192.168.1.10:3211/m/pair#${TOKEN}.${PIN}`]) {
      const parsed = parsePairingLink(text);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok ? "" : parsed.error).toMatch(/older grabberX on the PC/);
      // The camera still takes it, so the user sees why.
      expect(looksLikePairingLink(text)).toBe(true);
    }
  });

  it.each([
    "",
    "hello",
    "https://192.168.1.10:3211/m",
    "https://192.168.1.10:3211/m/pair#",
    "https://192.168.1.10:3211/m/pair#tooshort",
    `https://192.168.1.10:3211/m/pair#${TOKEN}.short`,
    `https://192.168.1.10:3211/m/pair#${TOKEN}.${PIN}.${PIN}`,
    `https://192.168.1.10:3211/m/pair#${TOKEN}.${PIN.slice(1)}+`,
    `https://192.168.1.10:3211/other#${TOKEN}.${PIN}`,
    `ftp://192.168.1.10/m/pair#${TOKEN}.${PIN}`,
    `https://evil.example@192.168.1.10/m/pair#${TOKEN}.${PIN}`,
  ])("refuses %j", (text) => {
    expect(parsePairingLink(text).ok).toBe(false);
  });
});

describe("needsSecurePairing", () => {
  it("asks a phone that talks plain HTTP to pair again, and no other", () => {
    expect(needsSecurePairing({ baseUrl: "http://192.168.1.10:3211", token: "t" })).toBe(true);
    expect(needsSecurePairing({ baseUrl: "https://192.168.1.10:3211", token: "t", pin: PIN })).toBe(false);
    expect(needsSecurePairing({ baseUrl: "https://pc.tail1234.ts.net", token: "t" })).toBe(false);
    expect(needsSecurePairing(null)).toBe(false);
  });
});

describe("pair", () => {
  it("sends the code and this phone's Drive key over HTTPS, and keeps the pin with the session", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "set-cookie": "gather_m=session-token; HttpOnly; Secure" } });
    }) as unknown as typeof fetch;
    const session = await pair(`https://192.168.1.10:3211/m/pair#${TOKEN}.${PIN}`, fetchImpl, "grabberX", "drive-public-key");
    expect(session).toEqual({ baseUrl: "https://192.168.1.10:3211", token: "session-token", pin: PIN });
    expect(calls).toEqual([{ url: "https://192.168.1.10:3211/m/api/pair", body: { token: TOKEN, driveKey: "drive-public-key" } }]);
  });

  it("sends no key when the phone has none, and never pairs from an old code", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 200, headers: { "set-cookie": "gather_m=t" } });
    }) as unknown as typeof fetch;
    await pair(`https://pc.tail1234.ts.net/m/pair#${TOKEN}`, fetchImpl);
    expect(bodies).toEqual([{ token: TOKEN }]);
    await expect(pair(`http://192.168.1.10:3211/m/pair#${TOKEN}`, fetchImpl)).rejects.toThrow(/older grabberX/);
    expect(bodies).toHaveLength(1);
  });
});
