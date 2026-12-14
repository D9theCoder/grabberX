import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertSafeMediaRoot, isReserved, isValidFolderName, RESERVED, resolveAccountDir } from "@/server/paths";

const root = process.platform === "win32" ? "C:\\media" : "/media";

describe("isValidFolderName", () => {
  it.each(["username", "yearacct", "a.b-c_1", "A1", "a".repeat(64), "console", "com10", "auxiliary", "nullable"])(
    "accepts %s",
    (name) => {
      expect(isValidFolderName(name)).toBe(true);
    },
  );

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

  it("lists the state folder, and lets real accounts through", () => {
    expect(RESERVED.has(".gather")).toBe(true);
    for (const name of ["username", "yearacct", "second_account", "docs2"]) expect(isReserved(name), name).toBe(false);
  });
});

describe("resolveAccountDir", () => {
  it("resolves inside the media root, also for a name that merely looks like the root", () => {
    expect(resolveAccountDir(root, "username")).toBe(join(root, "username"));
    expect(resolveAccountDir(`${root}${process.platform === "win32" ? "\\" : "/"}`, "a.b")).toBe(join(root, "a.b"));
    expect(resolveAccountDir(root, "media")).toBe(join(root, "media"));
  });

  it.each(["..", "../..", "a/../../b", "a\\..\\..\\b", "C:\\Windows", "/etc", "a/b"])("throws for %s, which leaves the root", (name) => {
    expect(() => resolveAccountDir(root, name)).toThrow();
  });
});

describe("assertSafeMediaRoot", () => {
  const app = join(root, "app");
  const state = join(root, "state");

  it("accepts a folder outside every protected directory, including a look-alike sibling", () => {
    expect(() => assertSafeMediaRoot(join(root, "library"), [app, state])).not.toThrow();
    expect(() => assertSafeMediaRoot(join(root, "library"), [])).not.toThrow();
    expect(() => assertSafeMediaRoot(join(root, "app-media"), [app])).not.toThrow();
  });

  it("rejects a protected directory, anything inside it, and a folder that contains one", () => {
    expect(() => assertSafeMediaRoot(app, [app])).toThrow(/inside the app's own folder/);
    expect(() => assertSafeMediaRoot(join(app, "media"), [app])).toThrow(/inside the app's own folder/);
    expect(() => assertSafeMediaRoot(join(state, "runs"), [app, state])).toThrow(/inside/);
    expect(() => assertSafeMediaRoot(root, [app])).toThrow(/contain the app's own folder/);
  });

  it.runIf(process.platform === "win32")("compares Windows paths case-insensitively", () => {
    expect(() => assertSafeMediaRoot(join(root.toUpperCase(), "APP", "x"), [app])).toThrow(/inside/);
  });
});
