import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { makeSandbox } from "@/test/kit";
import { getAccountMarks, recordOpened, renameAccountState } from "@/server/gallery-state";

let home = "";
beforeEach(async () => {
  const box = await makeSandbox();
  home = box.home;
  return box.remove;
});

const MINUTE = 60_000;

describe("most viewed", () => {
  it("counts an opening once per sitting and keeps the score in gallery.json", async () => {
    await recordOpened("alice", 0);
    await recordOpened("alice", 5 * MINUTE);
    await recordOpened("alice", 60 * MINUTE);
    const marks = await getAccountMarks("alice");
    expect(marks.openedAt).toBe(60 * MINUTE);
    expect(marks.views?.score).toBeCloseTo(2, 2);
    expect(marks.views?.lastAt).toBe(60 * MINUTE);
    const saved = JSON.parse(await readFile(join(home, "gallery.json"), "utf8"));
    expect(Object.values(saved.accounts)[0]).toMatchObject({ views: { lastAt: 60 * MINUTE } });
  });

  it("moves with a renamed account", async () => {
    await recordOpened("alice", 0);
    await renameAccountState("alice", "alice2");
    expect((await getAccountMarks("alice2")).views?.score).toBe(1);
    expect((await getAccountMarks("alice")).views).toBeUndefined();
  });
});
