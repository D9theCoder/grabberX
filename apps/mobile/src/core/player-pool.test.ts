import { describe, expect, it } from "vitest";
import { createPlayerPool } from "./player-pool";

function setup() {
  const made: { loaded: string[]; released: boolean; fail: boolean }[] = [];
  const waiting: (() => void)[] = [];
  const pool = createPlayerPool(
    () => {
      const state = { loaded: [] as string[], released: false, fail: false };
      made.push(state);
      return {
        state,
        replaceAsync: (source: { uri: string }) => {
          state.loaded.push(source.uri);
          return state.fail ? Promise.reject(new Error("no")) : Promise.resolve();
        },
        release: () => {
          state.released = true;
        },
      };
    },
    { spares: 2, later: (task) => waiting.push(task) },
  );
  const settle = () => {
    for (const task of waiting.splice(0)) task();
  };
  return { pool, made, settle, live: () => made.filter((player) => !player.released).length };
}

const clip = (uri: string) => ({ uri });

describe("player pool", () => {
  it("hands over the player that has already loaded the video, without loading it again", () => {
    const { pool, made } = setup();
    pool.preload(clip("a"));
    expect(pool.take(clip("a")).state.loaded).toEqual(["a"]);
    expect(made).toHaveLength(1);
  });

  it("never keeps more than its spares waiting, however many videos are touched", () => {
    const { pool, made } = setup();
    for (const uri of ["a", "b", "c", "d", "e"]) pool.preload(clip(uri));
    expect(made).toHaveLength(2);
    // The two wanted last are the two still loaded.
    expect(pool.take(clip("d")).state.loaded.at(-1)).toBe("d");
    expect(pool.take(clip("e")).state.loaded.at(-1)).toBe("e");
    expect(made).toHaveLength(2);
  });

  it("releases a player that has been shown and warms a fresh one afterwards", () => {
    const { pool, made, settle, live } = setup();
    const first = pool.take(clip("a"));
    pool.give(first);
    expect(first.state.released).toBe(true);
    expect(live()).toBe(0);
    settle();
    expect(live()).toBe(1);
    expect(pool.take(clip("b"))).not.toBe(first);
    expect(made).toHaveLength(2);
  });

  it("leaves nothing behind once drained, even with a refill on the way", () => {
    const { pool, settle, live } = setup();
    pool.preload(clip("a"));
    pool.give(pool.take(clip("b")));
    pool.drain();
    settle();
    expect(live()).toBe(0);
  });

  it("readies a player for a video just before it loads it", () => {
    const order: string[] = [];
    const pool = createPlayerPool(
      () => ({
        replaceAsync: (source: { uri: string }) => {
          order.push(`load ${source.uri}`);
          return Promise.resolve();
        },
        release: () => {},
      }),
      { spares: 2, later: () => {}, before: (_player, source) => order.push(`ready ${source.uri}`) },
    );
    pool.preload(clip("a"));
    pool.take(clip("a"));
    pool.take(clip("b"));
    expect(order).toEqual(["ready a", "load a", "ready b", "load b"]);
  });
});
