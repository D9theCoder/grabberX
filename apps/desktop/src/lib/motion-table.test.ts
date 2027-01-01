import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { DURATION, EASE_OUT } from "@grabberx/shared/lib/motion-core";

const REPO = join(import.meta.dirname, "../../../..");
const read = (path: string) => readFileSync(join(REPO, path), "utf8");

/** Looks that copy somebody else's motion on purpose, and what has no moment of its own to share. */
const OWN_MOTION = /liquid-glass|[\\/]shadcn|glass\.css$|material|\.test\.|\.d\.ts$/;

function sources(folder: string): string[] {
  return readdirSync(join(REPO, folder), { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => /\.(tsx?|css)$/.test(path) && !OWN_MOTION.test(path));
}

/** A duration written where the table should be asked. */
const OWN_DURATION = /\bduration-(?:\d+|\[\d)|\bduration: ?\d{2,}|\.duration\(\d|\bcubic-bezier\(|\bEasing\.bezier\(\s*0?\.\d/;

describe("the one motion table", () => {
  it("is what globals.css says", () => {
    const css = read("apps/desktop/src/app/globals.css");
    for (const [name, ms] of Object.entries(DURATION)) expect(css).toContain(`--transition-duration-${name}: ${ms}ms;`);
    expect(css).toContain(`--ease-out: cubic-bezier(${EASE_OUT.join(", ")});`);
  });

  it.each(["apps/desktop/src", "apps/mobile/src"])("is where every file of %s takes its durations and curves from", (folder) => {
    const own = sources(folder)
      .filter((path) => !/globals\.css$|[\\/](?:ui|lib)[\\/]motion\.tsx?$/.test(path))
      .flatMap((path) =>
        read(path)
          .split("\n")
          .flatMap((line, index) => (OWN_DURATION.test(line) ? [`${relative(".", path)}:${index + 1} ${line.trim()}`] : [])),
      );
    expect(own).toEqual([]);
  });
});
