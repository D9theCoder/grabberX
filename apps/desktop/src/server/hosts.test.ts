import { afterEach, describe, expect, it, vi } from "vitest";
import { isAllowedHost, isAllowedOrigin } from "@/server/hosts";

afterEach(() => vi.unstubAllEnvs());

describe("with GATHER_PORT set", () => {
  it("follows the configured port and no longer accepts 3210", () => {
    vi.stubEnv("GATHER_PORT", "4501");
    expect([isAllowedHost("127.0.0.1:4501"), isAllowedHost("localhost:4501"), isAllowedHost("127.0.0.1:3210")]).toEqual([true, true, false]);
    expect([isAllowedOrigin("http://127.0.0.1:4501"), isAllowedOrigin("http://127.0.0.1:3210")]).toEqual([true, false]);
  });
});

describe("isAllowedHost", () => {
  it.each(["127.0.0.1:3210", "localhost:3210", "LocalHost:3210"])("accepts the loopback host %s", (host) => {
    expect(isAllowedHost(host)).toBe(true);
  });

  it.each([null, undefined, "", "localhost:3000", "127.0.0.1", "127.0.0.1:3210.evil.com", "evil.com", "evil.com:3210",
    "localhost:3210.evil.com", "192.168.1.10:3210"])("rejects %s", (host) => {
    expect(isAllowedHost(host)).toBe(false);
  });
});

describe("isAllowedOrigin", () => {
  it.each([null, undefined, "http://127.0.0.1:3210", "http://localhost:3210"])("allows %s", (origin) => {
    expect(isAllowedOrigin(origin)).toBe(true);
  });

  it.each(["http://evil.com", "null", "https://localhost:3210", ""])("rejects %j", (origin) => {
    expect(isAllowedOrigin(origin)).toBe(false);
  });
});
