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
