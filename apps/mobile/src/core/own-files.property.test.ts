import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { NO_PHONE_ACCESS } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import { ownFileName } from "@grabberx/shared/lib/own-files";
import { FileProblem } from "@grabberx/shared/lib/own-upload";
import type { OwnFileAnswer } from "@grabberx/shared/lib/own-upload";
import { act, fetchAccess, sendOwnPart } from "./api";
import type { Fetch, Session } from "./api";
import { checkNewFolder, GIVE_UP_MS, PHONE_PART_BYTES, saveInto, saveNewFolder, TOO_OLD, whyNotAdd, withPicked } from "./own-files";
import type { OwnFilesPc, PickedFile } from "./own-files";

const session: Session = { baseUrl: "https://192.168.1.5:3211", token: "secret" };
const MB = 1024 * 1024;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** The PC's side as the phone meets it: `own-files.property` on the PC tries the real one against the same loop. */
function pcWith({ folders = [] as string[], luck = [] as string[], refuse = null as OwnFileAnswer | null }) {
  const made = new Map<string, Map<string, number>>(folders.map((name) => [name, new Map()]));
  const parts = new Map<string, number>();
  const state = { made, parts, largest: 0, requests: 0 };
  const fetchImpl: Fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/m/api/act") {
      const action = JSON.parse(String(init!.body)) as PhoneAction;
      if (action.action === "own.create") {
        if (made.has(action.folder)) return json(409, { ok: false, error: "It already exists." });
        if (action.linked?.account === "taken") return json(409, { ok: false, field: "account", error: 'It is in "taken".' });
        made.set(action.folder, new Map());
        return json(200, { ok: true, folder: action.folder });
      }
      if (action.action === "own.discard" && made.get(action.account)?.size === 0) made.delete(action.account);
      if (action.action === "own.drop") parts.delete(action.upload);
      return json(200, { ok: true });
    }
    state.requests += 1;
    const now = luck.shift() ?? "fine";
    if (now === "gone") throw new TypeError("Network request failed");
    if (now === "hotel") return json(200, { portal: "Sign in to the Wi-Fi" });
    if (refuse && !refuse.ok) return json(refuse.status, refuse);
    const body = init!.body as unknown as Uint8Array;
    state.largest = Math.max(state.largest, body.length);
    const upload = searchParams.get("upload")!;
    const have = parts.get(upload) ?? 0;
    const files = made.get(searchParams.get("account")!)!;
    let answer: OwnFileAnswer;
    if (files.has(upload)) answer = { ok: true, done: true, added: true };
    else if (Number(searchParams.get("offset")) !== have) answer = { ok: true, done: false, have };
    else if (have + body.length < Number(searchParams.get("size"))) {
      parts.set(upload, have + body.length);
      answer = { ok: true, done: false, have: have + body.length };
    } else {
      parts.delete(upload);
      files.set(upload, have + body.length);
      answer = { ok: true, done: true, added: true };
    }
    if (now === "answer lost") throw new TypeError("Network request failed");
    return json(200, answer);
  };
  return { state, fetchImpl };
}

function phoneWith(fetchImpl: Fetch, { stopAfter = Infinity, unreadable = "" } = {}) {
  const stop = new AbortController();
  let waited = 0;
  let id = 0;
  let reads = 0;
  const pc: OwnFilesPc = {
    act: (action) => act(session, action, fetchImpl),
    sendPart: (query, bytes) => sendOwnPart(session, query, bytes, stop.signal, fetchImpl),
    read: async (file, from, to) => {
      if ((reads += 1) > stopAfter) stop.abort();
      if (file.name === unreadable) throw new FileProblem(`${file.name} couldn't be read.`);
      return new Uint8Array(to - from);
    },
    newId: () => String((id += 1)).padStart(32, "0"),
    stop: stop.signal,
    wait: async (ms) => void (waited += ms),
    onProgress: () => undefined,
  };
  return { pc, waited: () => waited };
}

const sizes = fc.array(fc.integer({ min: 1, max: 5 * MB }), { minLength: 1, maxLength: 4 });
const picked = (all: readonly number[]): PickedFile[] => all.map((size, at) => ({ uri: `content://media/${at}`, name: `${at}.mp4`, size, modified: 0 }));
const LUCK = fc.array(fc.constantFrom("fine", "gone", "answer lost", "hotel"), { maxLength: 25 });

holds("a new folder gets every file once and whole over a connection that comes and goes, and one that got none isn't kept", [sizes, LUCK, fc.option(fc.nat(8), { nil: undefined })], async (all, luck, stopAfter) => {
  const { state, fetchImpl } = pcWith({ luck: [...luck] });
  const { pc } = phoneWith(fetchImpl, { stopAfter });
  const saved = await saveNewFolder(pc, { name: "holiday", linked: false, account: { site: "x", account: "" } }, picked(all));
  const there = [...(state.made.get("holiday")?.values() ?? [])];
  expect(there).toEqual(all.slice(0, there.length));
  expect(state.made.has("holiday")).toBe(there.length > 0);
  if (stopAfter === undefined) expect([saved.folder, there.length]).toEqual(["holiday", all.length]);
  // Stop isn't a failure, and leaves no half of a file. A file whose last part was on its way may still have arrived.
  if (saved.folder === null) expect([saved.error, there.length <= 1]).toEqual([null, true]);
  else expect(saved.danger).toBe(false);
  expect(state.parts.size).toBe(0);
  expect(state.largest).toBeLessThanOrEqual(PHONE_PART_BYTES);
}, { runs: 150 });

holds("a PC that stays away or refuses ends the copy with its reason, and a file Android won't give is passed over", [sizes, fc.constantFrom(401, 403, 404, 409, 507, "away" as const, "unreadable" as const)], async (all, why) => {
  const files = picked([...all, 10]);
  const { state, fetchImpl } = pcWith({
    folders: ["alice"],
    luck: why === "away" ? Array<string>(1000).fill("gone") : [],
    refuse: typeof why === "number" ? { ok: false, status: why, error: "The PC's reason." } : null,
  });
  const { pc, waited } = phoneWith(fetchImpl, { unreadable: why === "unreadable" ? "0.mp4" : "" });
  const said = await saveInto(pc, "alice", files);
  expect(said.danger).toBe(true);
  if (why === "unreadable") {
    expect([...state.made.get("alice")!.values()]).toEqual([...all.slice(1), 10]);
    expect(said.text).toContain("0.mp4 couldn't be read.");
    return;
  }
  expect(said.text).toContain(why === "away" ? "Your PC stopped answering." : "The PC's reason.");
  if (why === "away") expect(waited()).toBeGreaterThanOrEqual(GIVE_UP_MS);
  // The files after it would fare the same, so they aren't tried.
  else expect(state.requests).toBe(1);
}, { runs: 60 });

const name = fc.oneof(fc.constantFrom("", " ", "holiday", "a b", "x.", "é", "a".repeat(65)), fc.string({ maxLength: 70 }));
holds("Save waits for a name the PC takes, a file and, with the switch on, an account", [name, fc.boolean(), fc.constantFrom("", "alice", "not an account", "https://x.com/alice"), fc.nat(2)], (folder, linked, account, files) => {
  const { ready, ...problems } = checkNewFolder({ name: folder, linked, account: { site: "x", account } }, files);
  const goodName = /^[\w.-]{1,64}$/.test(folder.trim()) && !folder.trim().endsWith(".");
  const goodAccount = !linked || (account !== "" && account !== "not an account");
  expect(ready).toBe(goodName && goodAccount && files > 0);
  // What is empty isn't wrong yet, and an account nobody sees isn't either.
  expect(problems.name !== undefined).toBe(folder.trim() !== "" && !goodName);
  expect(problems.account !== undefined).toBe(linked && account === "not an account");
});

const asset = fc.record({
  uri: fc.constantFrom("content://a", "content://b", "content://c"),
  name: fc.constantFrom("IMG_1.JPG", "clip.mp4", "msf:42", "notes.pdf", "IMG_2.heic"),
  size: fc.constantFrom(undefined, 0, 5),
  mimeType: fc.constantFrom(undefined, "image/jpeg", "video/mp4", "image/heic", "application/pdf"),
  lastModified: fc.constant(1_700_000_000_000),
});
holds("what was picked is listed once, under a name the PC takes, and the rest is counted", [fc.array(asset, { maxLength: 6 })], (assets) => {
  const { files, left } = withPicked([], assets);
  expect(new Set(files.map(({ uri }) => uri)).size).toBe(files.length);
  for (const file of files) {
    expect(ownFileName(file.name)).not.toBeNull();
    expect(file.size).toBeGreaterThan(0);
    // Android's name is kept, with the ending it left out.
    expect(assets.some((from) => from.uri === file.uri && file.name.startsWith(from.name))).toBe(true);
  }
  expect(left).toBe(assets.filter((from) => withPicked([], [from]).files.length === 0).length);
  expect(withPicked(files, assets).files).toEqual(files);
});

holds("a phone says whether the PC is away, too old or has the switch off, and the PC's reason lands by its field", [fc.boolean(), fc.constantFrom("on", "off", "old")], async (away, pc) => {
  const access = await fetchAccess(session, async () => json(200, { ok: true, access: { canDownload: true, ...(pc === "old" ? {} : { canAddFiles: pc === "on" }) } }));
  const why = whyNotAdd(away, access, pc === "on" ? ["canAddFiles"] : []);
  // Away they wait on the phone, by what the PC allowed last.
  if (away) expect(why).toBe(pc === "on" ? null : 'Needs "Can add folders and files".');
  else if (pc === "old") expect(why).toBe(TOO_OLD);
  else expect(why).toBe(pc === "on" ? null : 'Needs "Can add folders and files".');
  expect(whyNotAdd(false, NO_PHONE_ACCESS, null)).not.toBeNull();
  // Only a PC that names both knows TikTok as a site, and stories.
  expect(access.tooOldForStories).toBe(true);
  const newer = await fetchAccess(session, async () => json(200, { ok: true, access: {}, knows: ["tiktok", "stories", "later"] }));
  expect(newer.tooOldForStories).toBeUndefined();

  const { fetchImpl } = pcWith({ folders: ["here"] });
  const save = (folder: string, account: string, using = fetchImpl) => saveNewFolder(phoneWith(using).pc, { name: folder, linked: true, account: { site: "x", account } }, picked([1]));
  expect(await save("new", "taken")).toEqual({ folder: null, field: "account", error: 'It is in "taken".' });
  expect(await save("here", "alice")).toEqual({ folder: null, error: "It already exists." });
  expect(await save("new", "alice", async () => json(400, { ok: false, error: "Invalid input" }))).toEqual({ folder: null, error: TOO_OLD });
}, { runs: 12 });
