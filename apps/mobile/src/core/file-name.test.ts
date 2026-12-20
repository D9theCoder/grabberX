import { describe, expect, it } from "vitest";
import { localFileName } from "./file-name";

describe("localFileName", () => {
  it("keeps an ordinary name as it is", () => {
    expect(localFileName("1790000000000000000_1.jpg")).toBe("1790000000000000000_1.jpg");
    expect(localFileName("My set (2).part-2.mp4")).toBe("My set (2).part-2.mp4");
  });

  it.each([
    ["../../files/prefs.json", "prefs.json"],
    ["..\\..\\prefs.json", "prefs.json"],
    ["/data/user/0/com.grabberx.mobile/files/x", "x"],
    ["..", "file"],
    [".", "file"],
    ["", "file"],
    ["a/", "file"],
    ["bad\u0000name.jpg", "badname.jpg"],
  ])("takes only the last part of %j", (name, expected) => {
    expect(localFileName(name)).toBe(expected);
  });
});
