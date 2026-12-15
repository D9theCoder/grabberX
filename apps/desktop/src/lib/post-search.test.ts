import { describe, expect, it } from "vitest";
import { parsePostQuery } from "@/lib/post-search";

const day = (year: number, month: number, date: number) => +new Date(year, month - 1, date);

describe("parsePostQuery", () => {
  it.each([
    ["Sunset Beach", { words: ["sunset", "beach"] }],
    ["2025", { words: [], from: day(2025, 1, 1), to: day(2026, 1, 1) }],
    ["2025-03", { words: [], from: day(2025, 3, 1), to: day(2025, 4, 1) }],
    ["2025-3-14", { words: [], from: day(2025, 3, 14), to: day(2025, 3, 15) }],
    ["cat march 2025", { words: ["cat"], from: day(2025, 3, 1), to: day(2025, 4, 1) }],
    ["dec 2024", { words: [], from: day(2024, 12, 1), to: day(2025, 1, 1) }],
    ["2025-01..2025-03-02", { words: [], from: day(2025, 1, 1), to: day(2025, 3, 3) }],
    // Not dates: in quotes, no such day, and a month that is a word.
    ['"2025" 2025-02-30 may', { words: ["2025", "2025-02-30", "may"] }],
    ["a..b 夕焼け", { words: ["a..b", "夕焼け"] }],
    ["  ", { words: [] }],
  ])("reads %j", (raw, expected) => expect(parsePostQuery(raw)).toEqual(expected));
});
