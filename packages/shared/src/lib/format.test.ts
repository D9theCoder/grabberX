import { describe, expect, it } from "vitest";
import { formatBytes } from "./format";
import { formatSpeed } from "./progress";

describe("formatBytes", () => {
  it("formats each unit, and moves up one when rounding reaches 1024", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5 MB");
    expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.5 GB");

    expect(formatSpeed(1024 * 1024 - 1)).toBe("1 MB/s");
    expect(formatSpeed(1536)).toBe("1.5 KB/s");
  });
});
