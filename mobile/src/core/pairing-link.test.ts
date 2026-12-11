import { describe, expect, it } from "vitest";
import { parsePairingLink } from "./pairing-link";

const TOKEN = "abcdefghijklmnopqrstuvwxy2";

describe("parsePairingLink", () => {
  it("reads the PC's link", () => {
    expect(parsePairingLink(`  http://192.168.1.10:3211/m/pair#${TOKEN}\n`)).toEqual({
      ok: true,
      baseUrl: "http://192.168.1.10:3211",
      token: TOKEN,
    });
  });

  it("uses plain HTTP for the https link, whose certificate Android apps don't trust", () => {
    expect(parsePairingLink(`https://100.101.102.103:3211/m/pair#${TOKEN}`)).toMatchObject({ baseUrl: "http://100.101.102.103:3211" });
  });

  it("keeps HTTPS for a Tailscale Serve address", () => {
    expect(parsePairingLink(`https://pc.tail1234.ts.net/m/pair#${TOKEN}`)).toMatchObject({ baseUrl: "https://pc.tail1234.ts.net" });
  });

  it.each([
    "",
    "hello",
    "http://192.168.1.10:3211/m",
    "http://192.168.1.10:3211/m/pair#",
    "http://192.168.1.10:3211/m/pair#tooshort",
    `http://192.168.1.10:3211/other#${TOKEN}`,
    `ftp://192.168.1.10/m/pair#${TOKEN}`,
    `http://evil.example@192.168.1.10/m/pair#${TOKEN}`,
  ])("refuses %j", (text) => {
    expect(parsePairingLink(text).ok).toBe(false);
  });
});
