import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { askedIn, LOOKS, partsOf, readAsk, SCREENS, THEMES } from "./e2e/lib/ask.mjs";

const PICTURES = Object.values(SCREENS).flat();
const words = fc.uniqueArray(fc.constantFrom(...Object.keys(LOOKS), ...THEMES, ...Object.keys(SCREENS), ...PICTURES, "/storage-kept"), { maxLength: 5 });
/** Every picture an ask comes to, by name. */
const all = (ask) => ask.looks.flatMap((look) => ask.themes.flatMap((theme) => [...PICTURES.filter((name) => ask.wants(look, name)), ...ask.routes].map((name) => `${look} ${theme} ${name}`)));

describe("what pictures are asked for", () => {
  holds("the emulators that share an ask take all of it, and nothing twice", [words], (asked) => {
    const text = asked.join(" ");
    const shared = partsOf(text).flatMap(({ asked: part }) => all(readAsk(part)));
    expect(new Set(shared).size).toBe(shared.length);
    // The pairing screen is Classic whatever the look, so each emulator has it.
    const known = (list) => list.filter((name) => !name.endsWith(" pair")).sort();
    expect(known(shared)).toEqual(known(all(readAsk(text))));
  });
  holds("a commit's message says the same as the words by themselves", [words, fc.string({ unit: fc.constantFrom("a", " ", ":", "\n") })], (asked, around) => {
    expect(askedIn(`${around}[screens: ${asked.join(", ")}]${around}`)).toBe(asked.join(", "));
  });
  it("needs its word in the message", () => {
    expect([askedIn("fix: the screens"), askedIn("test: look [screens]"), askedIn("")]).toEqual([null, "", null]);
  });
  it("takes tests by name, and refuses a word that means nothing", () => {
    expect(partsOf("test sideways, rapid open")).toEqual([{ name: "tests", asked: "test sideways, rapid open" }]);
    expect(readAsk("test sideways, rapid open").tests).toBe("sideways, rapid open");
    expect(() => readAsk("glas")).toThrow(/"glas" is no look/);
    expect(() => readAsk("/a'; reboot")).toThrow();
  });
});

describe("the workflow that takes them", () => {
  const read = (name) => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8").replaceAll("\r", "");
  const workflow = read("phone-screens.yml");
  const starts = /\non:\n([\s\S]*?)\n(?=\S)/.exec(workflow)[1].replace(/ *#.*/g, "");

  // Every push to main makes a release, and this must have no part in one.
  it("never runs for main, a tag, a pull request or by the clock", () => {
    expect([...starts.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name)).toEqual(["push", "workflow_dispatch"]);
    expect(starts).toMatch(/branches-ignore: \[main, "phone-pictures\/\*\*"\]/);
    expect(starts).not.toMatch(/tags/);
  });
  it("runs only when it is asked to", () => {
    expect(workflow).toContain("if: github.event_name == 'workflow_dispatch' || contains(github.event.head_commit.message, '[screens')");
  });
  it("is waited for by no release", () => {
    expect(read("build.yml")).not.toMatch(/phone-screens|phone-pictures/);
    expect(/\non:\n {2}push:\n {4}branches: \[main\]\n/.test(read("build.yml"))).toBe(true);
  });
});
