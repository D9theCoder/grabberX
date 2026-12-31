import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { LOOK_SIZE, packLooks, unpackLooks } from "./looks-file";

describe("the looks a phone keeps", () => {
  holds("come out as they went in, whatever the names, and a file cut short is no file", [fc.array(fc.string({ unit: "binary", maxLength: 12 }), { maxLength: 6 }), fc.integer({ min: -127, max: 127 }), fc.nat()], (paths, value, cut) => {
    const looks = Int8Array.from({ length: paths.length * LOOK_SIZE }, (_, index) => ((index + value) % 255) - 127);
    const packed = packLooks({ paths, looks });
    // A phone may get it as a piece of something longer.
    const inside = new Uint8Array(packed.length + 3);
    inside.set(packed, 3);
    expect(unpackLooks(inside.subarray(3))).toEqual({ paths, looks });
    if (paths.length > 0) expect(unpackLooks(packed.subarray(0, packed.length - 1 - (cut % 383)))).toBeNull();
  });
});
