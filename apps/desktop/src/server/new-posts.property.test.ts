import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
const NAMES = ["alice", "bob", "carol"] as const;
const act = fc.oneof(
  fc.record({ do: fc.constant("see" as const), account: fc.constantFrom(...NAMES), post: fc.integer({ min: 1, max: 4 }) }),
  fc.record({ do: fc.constant("all" as const) }),
  fc.record({ do: fc.constant("undo" as const) }),
);

describe("New", () => {
  holds(
    "New lists exactly the posts nobody saw, whatever was marked and undone",
    [fc.uniqueArray(fc.record({ account: fc.constantFrom(...NAMES), post: fc.integer({ min: 1, max: 4 }) }), { selector: ({ account, post }) => `${account}${post}`, minLength: 1 }), fc.array(act, { maxLength: 8 })],
    async (files, acts) => {
      const [state, media, store] = await Promise.all([import("@/server/gallery-state"), import("@/server/gallery-media"), import("@/server/store")]);
      await rm(box.media, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await mkdir(box.media, { recursive: true });
      await rm(join(box.home, "gallery.json"), { force: true });
      await store.saveSettings({ mediaRoot: box.media });
      const keyOf = (post: number) => `180000000000000000${post}`;
      await state.getAccountMarks("alice");
      await new Promise((resolve) => setTimeout(resolve, 15));
      for (const { account, post } of files) {
        await put(box.media, `${account}/archive.sqlite3`, "");
        await put(box.media, `${account}/Image/${keyOf(post)}_1.jpg`);
        await state.setAccountSource(account, { site: "x", account }, { keys: new Map() });
      }
      media.forgetWalks();
      let unseen = new Set(files.map(({ account, post }) => `${account}/${keyOf(post)}`));
      let before: { at: number; had: Set<string> } | null = null;
      let clock = Date.now() + 1000;
      for (const each of acts) {
        clock += 1000;
        if (each.do === "see") {
          await state.markPostsSeen([{ account: each.account, keys: [keyOf(each.post)], at: clock }]);
          unseen.delete(`${each.account}/${keyOf(each.post)}`);
          before?.had.delete(`${each.account}/${keyOf(each.post)}`);
        } else if (each.do === "all") {
          await state.markAllSeen([...NAMES], clock);
          before = { at: clock, had: unseen };
          unseen = new Set();
        } else {
          expect(await state.undoAllSeen(before?.at ?? 1)).toBe(before !== null);
          if (before) unseen = before.had;
          before = null;
        }
      }
      const page = await media.listNewPosts();
      expect(new Set([...(await media.newPostKeys())].flatMap(([account, posts]) => posts.map(({ key }) => `${account}/${key}`)))).toEqual(unseen);
      expect(page.total).toBe(unseen.size);
      expect(new Set(page.groups.flatMap(({ account, items }) => items.map(({ name }) => `${account}/${name.split("_")[0]}`)))).toEqual(unseen);
      for (const account of NAMES) {
        if (!files.some((file) => file.account === account)) continue;
        expect((await media.getAccountCard(account, "x")).newCount).toBe([...unseen].filter((id) => id.startsWith(`${account}/`)).length);
      }
    },
    { runs: 20 },
  );
});
