import { describe, expect, test } from "vitest";
import { shortMonth } from "./selection";

describe("the month in an album's toolbar", () => {
  test("is short on a narrow screen, and any other title stays as it is", () => {
    expect(["September 2026", "May 2026", "No date", "Instagram", "2026"].map(shortMonth)).toEqual(["Sep 2026", "May 2026", "No date", "Instagram", "2026"]);
  });
});
