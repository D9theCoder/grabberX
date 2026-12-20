import { describe, expect, it } from "vitest";
import { mapLimit } from "@/server/pool";

describe("mapLimit", () => {
  it("keeps the items' order", async () => {
    expect(await mapLimit([30, 1, 10], 2, async (ms) => new Promise((resolve) => setTimeout(() => resolve(ms), ms)))).toEqual([30, 1, 10]);
  });

  it("starts nothing more once one fails", async () => {
    const started: number[] = [];
    const work = mapLimit([1, 2, 3, 4, 5, 6], 2, async (item) => {
      started.push(item);
      await new Promise((resolve) => setTimeout(resolve, item));
      if (item === 1) throw new Error("no");
    });
    await expect(work).rejects.toThrow("no");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toEqual([1, 2]);
  });
});
