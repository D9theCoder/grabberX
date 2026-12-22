import { describe, expect, it } from "vitest";
import { mapLimit, room } from "@/server/pool";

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

describe("room", () => {
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("never lets in more than fits, and runs what is too big alone", async () => {
    const enter = room(10);
    let used = 0;
    let most = 0;
    const done: number[] = [];
    await Promise.all(
      [4, 4, 4, 25, 1, 9].map((cost) =>
        enter(cost, async () => {
          used += cost;
          if (cost > 10) expect(used).toBe(cost);
          else most = Math.max(most, used);
          await wait();
          used -= cost;
          done.push(cost);
        }),
      ),
    );
    expect(done).toHaveLength(6);
    expect(most).toBe(10);
  });

  it("gives the room back when a task fails", async () => {
    const enter = room(1);
    await expect(enter(1, () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await enter(1, async () => "in")).toBe("in");
  });
});
