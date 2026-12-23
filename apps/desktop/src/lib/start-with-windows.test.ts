import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { AT_LOGIN, loginItem, startedAtLogin, startsWithWindows } = createRequire(import.meta.url)("../../../../electron/lib.cjs");

describe("starting with Windows", () => {
  it("asks Windows for a start under one name, knows that start, and sees when Task Manager switched it off", () => {
    expect(startedAtLogin(["C:\\grabberX\\grabberX.exe", ...loginItem(true).args])).toBe(true);
    expect(startedAtLogin(["C:\\grabberX\\grabberX.exe"])).toBe(false);
    expect(startedAtLogin(undefined)).toBe(false);

    expect(loginItem(true)).toEqual({ openAtLogin: true, enabled: true, name: "grabberX", args: [AT_LOGIN] });
    expect(loginItem(false)).toMatchObject({ openAtLogin: false, name: "grabberX", args: [AT_LOGIN] });

    const item = { name: "grabberX", args: [AT_LOGIN], enabled: true };
    expect(startsWithWindows({ openAtLogin: false, launchItems: [item] })).toBe(true);
    expect(startsWithWindows({ openAtLogin: true, launchItems: [{ ...item, enabled: false }] })).toBe(false);
    expect(startsWithWindows({ openAtLogin: false, launchItems: [] })).toBe(false);
  });
});
