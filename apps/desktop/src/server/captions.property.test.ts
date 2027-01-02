import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { CaptionFiller, everyPost } from "@/server/caption-fill";
import { captionNotesDir, captionRows, captionStamps, closeCaptions, findCaptions, moveCaptions, refreshCaptions, renameCaptions, takeCaptionNotes, tellCaptions, wholeAccounts } from "@/server/caption-index";
import { forgetTrees } from "@/server/media-tree";
import { postMetadataFor } from "@/server/post-metadata";
import { RequestBudget } from "@/server/request-budget";
import { startProcess } from "@/server/runner";
import { RunQueue } from "@/server/run-queue";
import { saveRun, saveSettings } from "@/server/store";
import { fileSandbox, jobSpec, listen, put, runOf, settingsOf } from "@/test/kit";

const root = resolve(__dirname, "../../../..");
const exe = [process.env.GATHER_GALLERY_DL, join(root, "build", "gallery-dl", "gallery-dl.exe"), "C:\\tools\\gallery-dl.exe"].find((path) => path && existsSync(path));
const box = fileSandbox();
afterAll(closeCaptions);

const NAMES = ["ann", "ben"] as const;
const POSTS = [1, 2, 3] as const;
const keyOf = (post: number) => `180000000000000000${post}`;
const account = fc.constantFrom(...NAMES);
const post = fc.constantFrom(...POSTS);
const step = fc.oneof(
  // A download says something of a post, or only that it is there.
  fc.record({ do: fc.constant("note" as const), account, post, word: fc.option(fc.constantFrom("apple", "berry"), { nil: null }) }),
  // The metadata file beside it.
  fc.record({ do: fc.constant("file" as const), account, post }),
  fc.record({ do: fc.constant("unfile" as const), account, post }),
  fc.record({ do: fc.constant("read" as const) }),
  // The files of one post, or of all of them, go to the other account.
  fc.record({ do: fc.constant("move" as const), account, post: fc.option(post, { nil: null }) }),
);

describe("captions", () => {
  holds("a word finds exactly the posts whose newest known text has it, wherever it came from and wherever the files went", [fc.array(step, { maxLength: 14 })], async (steps) => {
    const told = new Map<string, string | null>();
    const files = new Set<string>();
    const dirOf = (name: string) => join(box.media, name);
    const media = (name: string, id: number) => `${name}/Image/${keyOf(id)}_1.jpg`;
    for (const name of NAMES) {
      for (const id of POSTS) {
        if (!existsSync(join(box.media, media(name, id)))) await put(box.media, media(name, id));
        await rm(join(box.media, `${media(name, id)}.json`), { force: true });
      }
    }
    const read = () => {
      // Files changed a moment ago, which the listing of a folder may not show yet.
      forgetTrees();
      return refreshCaptions(NAMES.map((folder) => ({ folder, dir: dirOf(folder), site: "x" as const })));
    };
    // One database for every input. A new one each time kept the disk so busy that the tests beside this one ran out of time.
    await read();
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(box.home, "captions.sqlite3"));
    db.exec("BEGIN; DELETE FROM told; DELETE FROM seen; DELETE FROM whole; DELETE FROM captions; COMMIT");
    db.close();
    const other = (name: string) => (name === "ann" ? "ben" : "ann");
    for (const each of steps) {
      if (each.do === "read") await read();
      else if (each.do === "note") {
        const key = `${each.account}/${each.post}`;
        const line = { gx_path: `\\\\?\\${join(box.media, media(each.account, each.post))}`, category: "twitter", tweet_id: 1, content: each.word ?? "", date: "2025-01-01 00:00:00" };
        // A stop can cut the last line off.
        await put(captionNotesDir(), "run.jsonl", `${JSON.stringify(line)}\n{"gx_path": "D:`);
        await takeCaptionNotes(box.media, { name: "run" });
        told.set(key, each.word ?? told.get(key) ?? null);
      } else if (each.do === "file") {
        await put(box.media, `${media(each.account, each.post)}.json`, JSON.stringify({ category: "twitter", content: "cherry" }));
        files.add(`${each.account}/${each.post}`);
      } else if (each.do === "unfile") {
        await rm(join(box.media, `${media(each.account, each.post)}.json`), { force: true });
        files.delete(`${each.account}/${each.post}`);
      } else {
        const to = other(each.account);
        for (const id of each.post === null ? POSTS : [each.post]) {
          const [from, target] = [`${each.account}/${id}`, `${to}/${id}`];
          if (files.delete(from)) {
            await rename(join(box.media, `${media(each.account, id)}.json`), join(box.media, `${media(to, id)}.json`));
            files.add(target);
          }
          if (!told.has(from)) continue;
          told.set(target, told.get(from) ?? told.get(target) ?? null);
          told.delete(from);
        }
        await moveCaptions(each.account, to, (key) => (each.post === null || key === keyOf(each.post) ? key : null));
      }
    }
    await read();
    for (const word of ["apple", "berry", "cherry"]) {
      const found = [...(await findCaptions([word]))].flatMap(([name, keys]) => [...keys].map((key) => `${name}/${key}`)).sort();
      const wanted = NAMES.flatMap((name) => POSTS.filter((id) => (told.get(`${name}/${id}`) ?? (files.has(`${name}/${id}`) ? "cherry" : null)) === word).map((id) => `${name}/${keyOf(id)}`)).sort();
      expect(found).toEqual(wanted);
    }
    // A phone's copy says the same, and is read again exactly when something in it changed.
    const stamps = await captionStamps();
    for (const name of NAMES) {
      const rows = new Map((await captionRows(name)).map(([id, text]) => [id, text]));
      for (const id of POSTS) expect(rows.get(keyOf(id)) ?? null).toBe(told.get(`${name}/${id}`) ?? (files.has(`${name}/${id}`) ? "cherry" : null));
      expect(stamps.has(name)).toBe(rows.size > 0);
    }
    await tellCaptions("ann", [{ post: "from-a-phone", said: { caption: "date", url: null, postedAt: null } }]);
    expect([...((await findCaptions(["date"])).get("ann") ?? [])]).toEqual(["from-a-phone"]);
    const after1 = await captionStamps();
    expect(after1.get("ann")).not.toBe(stamps.get("ann"));
    expect(after1.get("ben")).toBe(stamps.get("ben"));
    const after = new DatabaseSync(join(box.home, "captions.sqlite3"));
    try {
      const twice = after.prepare("SELECT account, post FROM captions GROUP BY account, post HAVING COUNT(*) > 1").all();
      expect(twice).toEqual([]);
    } finally {
      after.close();
    }
  });

  const lower = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const words = fc.string({ unit: fc.constantFrom("a", "B", "c", "%", "_", "\\", "\"", " ", "é", "É", "日"), maxLength: 5 });
  holds("a search finds a word as it is written, signs and all, and no words find nothing", [fc.array(words, { maxLength: 6 }), fc.array(words, { maxLength: 3 })], async (texts, asked) => {
    await tellCaptions("signs", texts.map((text, post) => ({ post: String(post), said: { caption: text, url: null, postedAt: null } })));
    const found = [...((await findCaptions(asked)).get("signs") ?? [])].sort();
    closeCaptions();
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(box.home, "captions.sqlite3"));
    db.exec("BEGIN; DELETE FROM told WHERE account = 'signs'; DELETE FROM captions WHERE account = 'signs'; COMMIT");
    db.close();
    const wanted = texts.flatMap((text, post) => (asked.length > 0 && asked.every((word) => lower(text).includes(lower(word))) ? [String(post)] : []));
    expect(found).toEqual(wanted.sort());
  }, { examples: [[["100%", "1000"], ["0%"]], [["a_b", "acb"], ["a_b"]], [["ab"], []]] });

  it("asks the trigram index, and doesn't read every caption", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    await findCaptions(["apple", "50%_off"]);
    const sql = prepare.mock.calls.map(([text]) => text).find((text) => text.includes("FROM captions"))!;
    prepare.mockRestore();
    const db = new DatabaseSync(join(box.home, "captions.sqlite3"), { readOnly: true });
    try {
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("%apple%", "%50%_off%") as { detail: string }[];
      expect(plan.map(({ detail }) => detail).join()).toMatch(/VIRTUAL TABLE INDEX 0:L0/);
    } finally {
      db.close();
    }
  });

  holds("getting captions asks for every post, however little the last download took", [fc.record({ range: fc.integer({ min: 1, max: 9 }), sincePostId: fc.constant("123456789012345678"), abortAfterSkipped: fc.integer({ min: 1, max: 9 }), parallel: fc.integer({ min: 2, max: 8 }) }, { requiredKeys: [] }), fc.boolean()], (advanced, dated) => {
    const all = everyPost(jobSpec({ ...(dated ? { dateFrom: "2025-01-01", dateTo: "2025-02-01" } : {}), content: ["stories", "posts"] }, advanced));
    expect(all).toEqual(everyPost(jobSpec()));
  });
});

describe.skipIf(!exe)("captions in the real gallery-dl", { timeout: 90_000 }, () => {
  it("notes down each file it saves, finds those of older posts without touching the archive, and writes nothing beside the media", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const asked: string[] = [];
    const site = await listen((request, response) => {
      asked.push(request.url!);
      const isPage = request.url === "/set";
      response.writeHead(200, { "content-type": isPage ? "text/html" : "image/png" });
      response.end(isPage ? `<title>Sch\u00f6ne {Welt} "\u5915\u713c\u3051"</title><img src="/a/one.jpg"><img src="/b/two.jpg">` : Buffer.concat([png, Buffer.from(request.url!)]));
    });
    const budget = new RequestBudget();
    try {
      await rm(box.media, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await mkdir(box.media, { recursive: true });
      const url = `http://127.0.0.1:${site.port}/set`;
      const spec = jobSpec({ site: "url", account: url, folder: "acct", media: "all" }, { cookies: { browser: "none" } });
      const pageReader = async () => ({ extractors: join(root, "scripts", "extractors") });
      const settings = { mediaRoot: box.media, galleryDlPath: exe!, cookies: { browser: "none" } } as const;
      await saveSettings(settings);
      const download = async (saveCaptions: boolean) => {
        const queue = new RunQueue({ getSettings: async () => settingsOf({ ...settings, saveCaptions }), startProcess, probeTotal: async () => undefined, pageReader, browser: () => null, budget, staggerMs: 0 });
        return queue.waitFor((await queue.enqueue(spec)).id);
      };
      const files = async () => (await readdir(join(box.media, "acct"), { recursive: true })).map((name) => name.replaceAll("\\", "/")).filter((name) => /\.\w+$/.test(name)).sort();

      expect(await download(false)).toMatchObject({ status: "done", counts: { saved: 2 } });
      const held = await files();
      const picture = held.find((name) => name.includes("one"))!;
      expect(await postMetadataFor("acct", picture)).toBeNull();
      expect([...(await wholeAccounts())]).toEqual([]);

      // The same download again has nothing to save, and still learns what its posts say.
      expect(await download(true)).toMatchObject({ status: "done", counts: { saved: 0, skipped: 2 } });
      expect((await postMetadataFor("acct", picture))?.caption).toBe('Sch\u00f6ne {Welt} "\u5915\u713c\u3051"');
      expect(await files()).toEqual(held);
      expect(await readdir(captionNotesDir())).toEqual([]);
      expect([...(await wholeAccounts())]).toEqual(["acct"]);

      await renameCaptions("acct", "gone");
      expect(await postMetadataFor("acct", picture)).toBeNull();
      await saveRun(runOf("2026-01-01T00-00-00_acct", spec, { status: "done" }));
      asked.length = 0;
      const filler = new CaptionFiller({ pageReader, budget, isBusy: () => false });
      expect(await filler.state()).toMatchObject({ running: false, left: 1 });
      filler.start();
      await filler.idle();
      expect(await filler.state()).toMatchObject({ running: false, left: 0, done: 1, failed: 0 });
      // The page, for its videos and for its pictures, and none of its files.
      expect([...new Set(asked)]).toEqual(["/set"]);
      expect((await postMetadataFor("acct", picture))?.caption).toContain("{Welt}");
      expect(await files()).toEqual(held);
    } finally {
      await budget.flush();
      await site.close();
    }
  });
});
