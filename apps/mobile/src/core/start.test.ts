import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "./start";

describe("within", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("goes on without what fails, also before it has begun", async () => {
    await expect(within(async () => Promise.reject(new Error("no")), 100, "nothing", "Drive")).resolves.toBe("nothing");
    const throws = (): Promise<string> => {
      throw new Error("no");
    };
    await expect(within(throws, 100, "nothing", "Drive")).resolves.toBe("nothing");
  });
});
