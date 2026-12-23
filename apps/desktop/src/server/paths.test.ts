import { describe, expect, it } from "vitest";
import { isReserved, isValidFolderName } from "@/server/paths";

describe("isValidFolderName", () => {
  // Traversal, separators, whitespace, over-long names, and the names Windows reserves for devices.
  it.each(["", ".", "..", "a/b", "a\\b", "../x", "..\\x", "C:\\Windows", "/etc", "a b", "a:b", "trail.", "a".repeat(65), "über",
    "con", "NUL", "aux.txt", "COM1", "lpt9.log", "prn"])("rejects %j", (name) => {
    expect(isValidFolderName(name)).toBe(false);
  });
});

describe("isReserved", () => {
  it.each(["src", "SRC", "Public", "NODE_MODULES", "electron", "E2E", "scripts", "release", "build", ".next", ".GATHER", ".git",
    "apps", "Packages", "Mobile", ".cache"])("knows %s as the app's, case-insensitively and for every dot-folder", (name) => {
    expect(isReserved(name)).toBe(true);
  });
});
