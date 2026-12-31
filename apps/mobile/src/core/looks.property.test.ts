import { describe, expect } from "vitest";
import { alike } from "@grabberx/shared/lib/similar";
import { fc, holds } from "@grabberx/shared/testing/property";
import { lookOfPath, withAccount } from "./looks";
import type { Alike } from "./looks";

const SIZE = 4;
const look = fc.array(fc.integer({ min: -127, max: 127 }), { minLength: SIZE, maxLength: SIZE });

describe("More like this on the phone", () => {
  holds("finds the same whatever the order of the accounts, best first, and never the post itself", [look, fc.array(fc.array(look, { maxLength: 5 }), { minLength: 1, maxLength: 4 })], (asked, accounts) => {
    const packed = accounts.map((looks, at) => ({ name: `a${at}`, looks: { paths: looks.map((_, index) => `Image/18000000000000000${at}${index}_1.jpg`), looks: Int8Array.from(looks.flat()) } }));
    const own = packed[0]!.looks.paths[0] ?? null;
    const run = (order: typeof packed) => order.reduce<Alike[]>((found, { name, looks }) => withAccount(found, Int8Array.from(asked), name, looks, name === "a0" ? own : null), []);
    const found = run(packed);
    const all = packed.flatMap(({ name, looks }) => looks.paths.map((path) => ({ id: `${name}/${path}`, score: alike(Int8Array.from(asked), lookOfPath(looks, path)!) })));
    expect(new Set(found.map(({ account, path }) => `${account}/${path}`))).toEqual(new Set(all.filter(({ id, score }) => score >= 0.4 && id !== `a0/${own}`).map(({ id }) => id)));
    expect(found.map(({ score }) => score)).toEqual(found.map(({ score }) => score).sort((a, b) => b - a));
    expect(run([...packed].reverse()).map(({ score }) => score)).toEqual(found.map(({ score }) => score));
  });
});
