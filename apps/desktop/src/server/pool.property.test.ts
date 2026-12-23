import { setImmediate as turn } from "node:timers/promises";
import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { mapLimit, remember, room, serial } from "@/server/pool";

const turns = async (count: number) => {
  for (let at = 0; at < count; at += 1) await turn();
};
const waits = fc.array(fc.nat(5), { maxLength: 20 });

describe("work side by side", () => {
  holds("mapLimit keeps the order and the limit, and does each once", [waits, fc.integer({ min: 1, max: 8 })], async (items, limit) => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    const results = await mapLimit(items.map((wait, index) => ({ wait, index })), limit, async ({ wait, index }) => {
      most = Math.max(most, ++running);
      await turns(wait);
      running -= 1;
      done.push(index);
      return index;
    });
    expect(results).toEqual(items.map((_, index) => index));
    expect(done.length).toBe(items.length);
    return most <= limit;
  });

  holds("mapLimit starts nothing once one failed", [waits, fc.integer({ min: 1, max: 8 }), fc.nat(19)], async (items, limit, bad) => {
    if (bad >= items.length) return;
    let failed = false;
    let after = 0;
    const work = mapLimit(items.map((wait, index) => ({ wait, index })), limit, async ({ wait, index }) => {
      if (failed) after += 1;
      await turns(wait);
      if (index !== bad) return;
      // Another may take its turn in the same moment; from the next one on, none does.
      void turn().then(() => (failed = true));
      throw new Error("no");
    });
    await expect(work).rejects.toThrow("no");
    await turns(12);
    return after === 0;
  });

  holds("serial runs one at a time, in order, also past a failure", [fc.array(fc.record({ wait: fc.nat(4), fails: fc.boolean() }), { maxLength: 12 })], async (tasks) => {
    const line = serial();
    const order: number[] = [];
    let running = 0;
    const answers = await Promise.allSettled(tasks.map(({ wait, fails }, index) => line(async () => {
      expect(++running).toBe(1);
      await turns(wait);
      running -= 1;
      order.push(index);
      if (fails) throw new Error("no");
      return index;
    })));
    expect(order).toEqual(tasks.map((_, index) => index));
    expect(answers.map(({ status }) => status === "rejected")).toEqual(tasks.map(({ fails }) => fails));
  });

  holds("room never lets in more than fits, lets everything in, and what is too big goes alone", [fc.integer({ min: 1, max: 20 }), fc.array(fc.record({ cost: fc.nat(30), wait: fc.nat(4), fails: fc.boolean() }), { maxLength: 15 })], async (size, tasks) => {
    const enter = room(size);
    let used = 0;
    let running = 0;
    const order: number[] = [];
    const answers = await Promise.allSettled(tasks.map(({ cost, wait, fails }, index) => enter(cost, async () => {
      used += cost;
      running += 1;
      order.push(index);
      if (used > size) expect(tasks.filter(({ cost: other }) => other > 0).length && used).toBe(cost);
      await turns(wait);
      used -= cost;
      running -= 1;
      if (fails) throw new Error("no");
    })));
    expect(order).toEqual(tasks.map((_, index) => index));
    expect(answers.every(({ status }, index) => (status === "rejected") === tasks[index]!.fails)).toBe(true);
    return running === 0;
  });
});

holds("a cache keeps the newest of what it was given, never more than its limit", [fc.array(fc.nat(9), { maxLength: 40 }), fc.integer({ min: 1, max: 6 })], (keys, max) => {
  const cache = new Map<number, number>();
  keys.forEach((key, at) => remember(cache, key, at, max));
  const newest = [...new Set([...keys].reverse())].slice(0, max).reverse();
  expect([...cache.keys()]).toEqual(newest);
  expect([...cache.values()]).toEqual(newest.map((key) => keys.lastIndexOf(key)));
});
