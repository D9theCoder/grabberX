import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { phoneActionSchema, PHONE_SEEN_BATCH } from "@grabberx/shared/lib/mobile-actions";
import { mergedKeys, newKeys, NOTHING_NEW, parseNewPosts, renamedNewPosts, seenBatches, seenHere, unseenAgain, withAllSeen, withAnswer, withDownloads, withTold } from "./new-posts";
import type { NewPosts } from "./new-posts";

const ACCOUNTS = ["alice", "bob", "constructor"] as const;
const post = fc.record({ account: fc.constantFrom(...ACCOUNTS), key: fc.constantFrom("1", "2", "3", "__proto__") });
const idOf = ({ account, key }: { account: string; key: string }) => `${account}/${key}`;
const shown = (state: NewPosts) => new Set([...(newKeys(state) ?? [])].flatMap(([account, keys]) => [...keys].map((key) => idOf({ account, key }))));
const listOf = (posts: readonly { account: string; key: string }[]) => ACCOUNTS.map((folder) => ({ folder: folder as string, keys: [...new Set(posts.filter((each) => each.account === folder).map(({ key }) => key))] })).filter(({ keys }) => keys.length > 0);

const step = fc.oneof(
  fc.record({ do: fc.constant("arrive" as const), post }),
  fc.record({ do: fc.constant("see" as const), post }),
  fc.record({ do: fc.constant("see on the PC" as const), post }),
  // The PC takes what waits, or the app closes or the connection goes on the way there.
  fc.record({ do: fc.constant("tell" as const), took: fc.nat(5) }),
  fc.record({ do: fc.constant("read" as const) }),
  fc.record({ do: fc.constant("restart" as const) }),
);

describe("what is new on the phone", () => {
  holds("a post seen on either side never comes back as new, and one nobody saw is never lost, whatever goes wrong between", [fc.array(step, { maxLength: 25 })], (steps) => {
    let state: NewPosts = NOTHING_NEW;
    const pc = new Set<string>();
    const posts = new Map<string, { account: string; key: string }>();
    const seen = new Set<string>();
    const read = () => (state = withAnswer(state, listOf([...pc].map((id) => posts.get(id)!))));
    for (const each of steps) {
      if (each.do === "arrive" && !posts.has(idOf(each.post))) {
        posts.set(idOf(each.post), each.post);
        pc.add(idOf(each.post));
      } else if (each.do === "see") {
        if (shown(state).has(idOf(each.post))) seen.add(idOf(each.post));
        state = seenHere(state, [{ account: each.post.account, keys: [each.post.key] }], 5);
      } else if (each.do === "see on the PC") {
        if (pc.delete(idOf(each.post))) seen.add(idOf(each.post));
      } else if (each.do === "tell") {
        const took = state.waiting.slice(0, each.took);
        for (const one of took) pc.delete(idOf(one));
        state = withTold(state, took);
      } else if (each.do === "read") read();
      else if (each.do === "restart") state = parseNewPosts(JSON.stringify(state));
    }
    read();
    expect(shown(state)).toEqual(new Set([...posts.keys()].filter((id) => !seen.has(id))));
  });

  holds("what this phone downloads is new until it is seen, on either side of the way to the PC", [fc.array(fc.oneof(fc.record({ do: fc.constant("download" as const), post }), fc.record({ do: fc.constant("see" as const), post }), fc.record({ do: fc.constantFrom("send" as const, "read" as const, "tell" as const, "restart" as const) })), { maxLength: 25 })], (steps) => {
    let state: NewPosts = withAnswer(NOTHING_NEW, []);
    const all = new Map<string, { account: string; key: string }>();
    const [unsent, sent, pc, seen] = [new Set<string>(), new Set<string>(), new Map<string, number>(), new Set<string>()];
    let clock = 0;
    const lists = (ids: Iterable<string>) => listOf([...ids].map((id) => all.get(id)!));
    const read = () => (state = withAnswer(state, lists(pc.keys()), lists(unsent), clock));
    const tell = () => {
      const told = seenBatches(state.waiting, 3000).flatMap(({ posts }) => posts);
      // As the PC does it: a post that came in after it was seen is new.
      for (const each of told) if ((pc.get(idOf(each)) ?? Infinity) <= each.at) pc.delete(idOf(each));
      state = withTold(state, told);
    };
    for (const each of steps) {
      clock += 1;
      if (each.do === "download" && !all.has(idOf(each.post))) {
        all.set(idOf(each.post), each.post);
        unsent.add(idOf(each.post));
      } else if (each.do === "see") {
        if (shown(state).has(idOf(each.post))) seen.add(idOf(each.post));
        state = seenHere(state, [{ account: each.post.account, keys: [each.post.key] }], clock);
      } else if (each.do === "send") {
        for (const id of unsent) pc.set(id, clock), sent.add(id);
        unsent.clear();
      } else if (each.do === "read") read();
      else if (each.do === "tell") tell();
      else if (each.do === "restart") state = parseNewPosts(JSON.stringify(state));
      state = withDownloads(state, lists(unsent), lists(sent));
      expect(shown(state)).toEqual(new Set([...all.keys()].filter((id) => !seen.has(id))));
    }
    expect(shown(withAllSeen(state, clock)).size).toBe(0);
    for (const id of unsent) pc.set(id, clock), sent.add(id);
    unsent.clear();
    state = withDownloads(state, [], lists(sent));
    for (let round = 0; round < 3; round++) read(), tell();
    expect(new Set(pc.keys())).toEqual(new Set([...all.keys()].filter((id) => !seen.has(id))));
  });

  holds("the PC accepts every request, and each waiting post is in one of them with its own time", [fc.uniqueArray(fc.record({ account: fc.string({ unit: "grapheme", minLength: 1, maxLength: 40 }), key: fc.string({ unit: "grapheme", minLength: 1, maxLength: 60 }), at: fc.nat(3) }), { selector: (each) => `${each.account}\0${each.key}`, maxLength: 450 })], (waiting) => {
    const batches = seenBatches(waiting, 3000);
    for (const { action, posts } of batches) {
      expect(new TextEncoder().encode(JSON.stringify(action)).length).toBeLessThanOrEqual(3000);
      expect(posts.length).toBeLessThanOrEqual(PHONE_SEEN_BATCH);
      expect(action.seen.flatMap(({ account, keys, at }) => keys.map((key) => ({ account, key, at })))).toEqual(posts);
    }
    expect(new Set(batches.flatMap(({ posts }) => posts))).toEqual(new Set(waiting));
    expect(batches.flatMap(({ posts }) => posts).length).toBe(waiting.length);
    expect(phoneActionSchema.safeParse({ action: "posts.seen", seen: [{ account: "alice", keys: ["1"], at: 1 }] }).success).toBe(true);
  });

  holds("Undo brings back exactly what was marked, and a rename takes everything along", [fc.array(post, { maxLength: 12 }), fc.array(post, { maxLength: 6 })], (posts, before) => {
    const start = seenHere(withAnswer(NOTHING_NEW, listOf(posts)), before.map(({ account, key }) => ({ account, keys: [key] })), 1);
    const all = seenHere(start, [...(newKeys(start) ?? [])].map(([account, keys]) => ({ account, keys })), 2);
    expect(shown(all).size).toBe(0);
    expect(shown(unseenAgain(all, all.waiting.filter((each) => !start.waiting.includes(each))))).toEqual(shown(start));
    expect(shown(renamedNewPosts(start, "bob", "robert"))).toEqual(new Set([...shown(start)].map((id) => id.replace(/^bob\//, "robert/"))));
  });

  holds("an open screen keeps every post it had, and gets the ones that came in", [fc.array(post, { maxLength: 8 }), fc.array(post, { maxLength: 8 })], (had, now) => {
    const [before, after] = [had, now].map((posts) => newKeys(withAnswer(NOTHING_NEW, listOf(posts))));
    const merged = mergedKeys(before!, after!)!;
    expect(new Set([...merged].flatMap(([account, keys]) => [...keys].map((key) => idOf({ account, key }))))).toEqual(new Set([...had, ...now].map(idOf)));
    if (now.every((each) => had.some((other) => idOf(other) === idOf(each)))) expect(merged).toBe(before);
  });
});
