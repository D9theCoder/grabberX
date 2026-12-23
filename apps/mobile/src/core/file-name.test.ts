import { describe, expect, it } from "vitest";
import { localFileName } from "./file-name";

describe("localFileName", () => {
  it.each([
    ["../../files/prefs.json", "prefs.json"],
    ["..\\..\\prefs.json", "prefs.json"],
    ["/data/user/0/com.grabberx.mobile/files/x", "x"],
    ["bad\u0000name.jpg", "badname.jpg"],
  ])("takes only the last part of %j", (name, expected) => {
    expect(localFileName(name)).toBe(expected);
  });
});
