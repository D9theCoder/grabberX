import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const android = fileURLToPath(new URL("./modules/phone-downloads/android/", import.meta.url));
const read = (path) => readFileSync(path, "utf8");

// Gradle has to find these files by itself: a script that copies them in first is not run by CI
// (docs/postmortems/2026-12-22-apk-without-page-reader.md).
describe("the phone's Python", () => {
  const list = /const PYTHON = \[([^\]]+)\]/.exec(read(fileURLToPath(new URL("../../scripts/check-apk.mjs", import.meta.url))));
  const files = [...(list?.[1] ?? "").matchAll(/"([^"]+)\.pyc"/g)].map((match) => `${match[1]}.py`);
  const added = [...read(join(android, "build.gradle")).matchAll(/srcDir "\$projectDir\/([^"]+)"/g)].map((match) => match[1]);
  const folders = ["src/main/python", ...added].map((folder) => join(android, folder));

  it("is listed in check-apk.mjs", () => {
    expect(files).toContain("grabberx_page.py");
  });

  it.each(files)("has %s in one folder Gradle reads", (file) => {
    expect(folders.filter((folder) => existsSync(join(folder, file)))).toHaveLength(1);
  });
});
