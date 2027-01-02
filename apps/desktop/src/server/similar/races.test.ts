import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { inTransaction } from "@/server/sqlite";
import { moveAccountFolder } from "@/server/library";
import { clearLooks, closeLooks, readLooks, similarProgress, similarTo } from "@/server/similar";
import { saveSettings } from "@/server/store";
import { deferred, fileSandbox, put, until } from "@/test/kit";

/** A model that answers when it is told to, so things can happen while it looks. */
const model = vi.hoisted(() => ({ asked: 0, go: null as Promise<void> | null }));
vi.mock("@/server/similar/model", () => ({
  LOOK_SIDE: 224,
  LOOK_SIZE: 384,
  similarFolder: () => "a-model",
  stopModel: async () => {},
  lookOf: async () => {
    model.asked += 1;
    await model.go;
    return new Int8Array(384).fill(7);
  },
}));

const box = fileSandbox();
const rows = () => {
  const db = new DatabaseSync(join(box.home, "similar.sqlite3"));
  try {
    return (db.prepare("SELECT account, path, length(look) AS size FROM looks ORDER BY account, path").all() as { account: string; path: string; size: number }[]).map(({ account, path, size }) => `${account}/${path} ${size}`);
  } finally {
    db.close();
  }
};
const picture = (name: string) => `Image/180000000000000001${name}_1.png`;

beforeAll(async () => {
  await saveSettings({ mediaRoot: box.media });
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "red" } }).png().toBuffer();
  for (const account of ["ann", "ben"]) {
    await put(box.media, `${account}/archive.sqlite3`, "");
    for (const name of ["1", "2", "3", "4"]) await put(box.media, `${account}/${picture(name)}`, png);
  }
});
beforeEach(async () => {
  await clearLooks();
  Object.assign(model, { asked: 0, go: null });
});
afterAll(closeLooks);

it("an account renamed in the middle of a pass keeps its looks, and none is left or made under its old name", async () => {
  await readLooks();
  const before = rows();
  expect(before).toHaveLength(8);
  await clearLooks();
  const go = deferred();
  Object.assign(model, { asked: 0, go: go.promise });
  const pass = readLooks();
  await until(() => model.asked > 0);
  const moved = moveAccountFolder("ben", "bob");
  setTimeout(go.resolve, 50);
  await moved;
  await pass;
  await readLooks();
  expect(rows()).toEqual(before.map((row) => row.replace("ben/", "bob/")));
  await moveAccountFolder("bob", "ben");
});

it("clearing while an answer is being worked out breaks neither, and keeps nothing from before", async () => {
  const go = deferred();
  model.go = go.promise;
  const answer = similarTo("ann", picture("1"));
  await until(() => model.asked > 0);
  const clearing = clearLooks();
  go.resolve();
  await clearing;
  expect(await answer).not.toHaveProperty("problem");
  await until(() => !similarProgress().running);
  expect((await similarTo("ann", picture("1"))).files).not.toHaveLength(0);
});

it("a change that fails halfway leaves everything as it was, and the next one works", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE t (n INTEGER UNIQUE)");
  const add = (...numbers: number[]) => () => numbers.forEach((n) => db.prepare("INSERT INTO t VALUES (?)").run(n));
  inTransaction(db, add(1));
  expect(() => inTransaction(db, add(2, 1))).toThrow();
  inTransaction(db, add(3));
  expect(db.prepare("SELECT n FROM t ORDER BY n").all()).toEqual([{ n: 1 }, { n: 3 }].map((row) => Object.assign(Object.create(null), row)));
  db.close();
});
