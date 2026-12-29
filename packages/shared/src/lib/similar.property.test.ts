import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { alike, mostAlike } from "./similar";

const SIZE = 4;
const look = fc.array(fc.integer({ min: -127, max: 127 }), { minLength: SIZE, maxLength: SIZE });

describe("what looks alike", () => {
  holds("the most alike are exactly the best of all, best first, none under the least and none skipped", [look, fc.array(look, { maxLength: 30 }), fc.integer({ min: 1, max: 8 }), fc.double({ min: -1, max: 1, noNaN: true }), fc.array(fc.nat(29))], (one, others, most, least, skipped) => {
    const wanted = Int8Array.from(one);
    const all = Int8Array.from(others.flat());
    const scores = others.map((other, index) => ({ index, score: alike(wanted, Int8Array.from(other)) }));
    const right = scores.filter(({ index, score }) => score >= least && !skipped.includes(index)).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, most);
    expect(mostAlike(wanted, all, { most, least, skip: (index) => skipped.includes(index) })).toEqual(right);
  });
});
