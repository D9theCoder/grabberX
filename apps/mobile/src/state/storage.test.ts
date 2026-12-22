import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = new Map<string, string>();
/** Writes wait here when a test holds them, so two can be under way at once. */
const gate: { hold: Promise<void> | null } = { hold: null };

vi.mock("expo-file-system", () => {
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get parentDirectory() {
      return { uri: this.uri.slice(0, this.uri.lastIndexOf("/")) };
    }
    get exists() {
      return disk.has(this.uri);
    }
    create() {
      if (this.exists) throw new Error("already there");
      disk.set(this.uri, "");
    }
    async text() {
      return disk.get(this.uri)!;
    }
    textSync() {
      return disk.get(this.uri)!;
    }
    async write(text: string) {
      disk.set(this.uri, text.slice(0, 1));
      await gate.hold;
      disk.set(this.uri, text);
    }
    writeSync(text: string) {
      disk.set(this.uri, text);
    }
    delete() {
      if (!disk.delete(this.uri)) throw new Error("not there");
    }
    rename(name: string) {
      const to = `${this.parentDirectory.uri}/${name}`;
      if (disk.has(to)) throw new Error("already there");
      disk.set(to, disk.get(this.uri)!);
      disk.delete(this.uri);
      this.uri = to;
    }
  }
  return { File, Directory: class {}, DownloadTask: class {}, Paths: { document: "doc", cache: "cache" } };
});
vi.mock("expo-media-library", () => ({}));
vi.mock("expo-sharing", () => ({}));
vi.mock("expo-secure-store", () => ({ deleteItemAsync: async () => {} }));
vi.mock("react-native", () => ({ Platform: { OS: "android", Version: 35 } }));
vi.mock("../../modules/smooth-motion", () => ({}));
vi.mock("../../modules/system", () => ({}));
vi.mock("./keep", () => ({}));

const { DEFAULT_PREFS, DEFAULT_VIDEO_ROOM_MB, forgetSavedFiles, loadListing, loadPrefs, loadVideoRoom, parsePrefs, prefsUnreadable, resetPrefs, saveListing, savePrefs, saveVideoRoom } = await import("./storage");

const PREFS = "doc/prefs.json";
const list = { ...DEFAULT_PREFS, view: "list" as const };

beforeEach(() => {
  disk.clear();
  gate.hold = null;
  forgetSavedFiles();
});

describe("the saved list", () => {
  const LIST = "doc/listing.json";
  const CHANGES = "doc/listing-changes.json";
  const file = (name: string, size = 1) => ({ id: `a/Image/${name}`, account: "a", folder: "Image", filename: name, kind: "image" as const, size, mtime: 5, v: `${size.toString(16)}-5` });
  const account = { folder: "a", site: "x", favorites: [] as string[], imageCount: 3, videoCount: 0, totalBytes: 3 } as never;
  const listing = (version: string, files: ReturnType<typeof file>[]) => ({ version, fetchedAt: 100, accounts: [account], files });
  const first = listing("one", [file("1.jpg"), file("2.jpg"), file("3.jpg")]);

  it("writes only what changed, and reads the two back as one", async () => {
    await saveListing(first);
    const whole = disk.get(LIST);
    const second = { ...listing("two", [first.files[0]!, { ...first.files[2]!, size: 9, v: "9-5" }, file("4.jpg")]), fetchedAt: 200 };
    await saveListing(second);
    expect(disk.get(LIST)).toBe(whole);
    expect(await loadListing()).toEqual(second);
    // And again, on a phone that has just started.
    const third = { ...second, version: "three", files: second.files.slice(0, 2) };
    await saveListing(third);
    expect(await loadListing()).toEqual(third);
  });

  it("writes a list with little in common whole, and the changes before it go", async () => {
    await saveListing(first);
    await saveListing({ ...first, version: "two" });
    expect(disk.has(CHANGES)).toBe(true);
    const many = listing("three", Array.from({ length: 2000 }, (_, at) => file(`${at}.jpg`, 7)));
    await saveListing(many);
    expect(disk.has(CHANGES)).toBe(false);
    expect(await loadListing()).toEqual(many);
  });

  it("reads the whole list alone when the changes are damaged or belong to another", async () => {
    await saveListing(first);
    await saveListing({ ...first, version: "two", files: first.files.slice(1) });
    const changes = disk.get(CHANGES)!;
    for (const path of [...disk.keys()]) if (path.startsWith(CHANGES)) disk.set(path, changes.slice(0, 40));
    expect(await loadListing()).toEqual(first);
    for (const path of [...disk.keys()]) if (path.startsWith(CHANGES)) disk.set(path, changes.replace("one|100|3", "zero|100|3"));
    expect(await loadListing()).toEqual(first);
  });

  it("is gone with the pairing, also when a write was still waiting", async () => {
    await saveListing(first);
    let go = () => {};
    gate.hold = new Promise<void>((resolve) => (go = resolve));
    const late = saveListing({ ...first, version: "two", files: first.files.slice(1) });
    await Promise.resolve();
    forgetSavedFiles();
    go();
    await late;
    expect([...disk.keys()].filter((path) => path.startsWith("doc/listing"))).toEqual([]);
    expect(await loadListing()).toBeNull();
  });
});

describe("the room for played videos", () => {
  it("is what it always was until it is changed, and again when what was saved makes no sense", () => {
    expect(loadVideoRoom()).toBe(DEFAULT_VIDEO_ROOM_MB);
    saveVideoRoom(2048);
    expect(loadVideoRoom()).toBe(2048);
    disk.set("doc/video-room.txt", "0");
    expect(loadVideoRoom()).toBe(DEFAULT_VIDEO_ROOM_MB);
  });
});

describe("prefs on the phone", () => {
  it("come back as saved, with anything not understood at its default", async () => {
    await savePrefs({ ...list, mayFavorite: false });
    expect(await loadPrefs()).toEqual({ ...list, mayFavorite: false });
    expect(parsePrefs(JSON.stringify({ view: "sideways", columns: 99, mayFavorite: "yes", thumbs: { keepUp: 1, saving: "no" } }))).toEqual(DEFAULT_PREFS);
  });

  it("go back to their defaults without letting go of anything kept here", () => {
    const keep = { ...DEFAULT_PREFS.keep, favorites: true, openedLimitMB: 5000, pinned: { "a/1.jpg": 1 }, workers: 4 };
    const kept = { keep: { ...keep, workers: DEFAULT_PREFS.keep.workers }, openedAt: { a: 1 }, seen: {}, thumbs: { keepUp: true, saving: true }, mayFavorite: true, driveOff: true };
    expect(resetPrefs({ ...list, ...kept, keep, videoMuted: true, onlyUnmetered: true, columns: 5 })).toEqual({ ...DEFAULT_PREFS, ...kept });
  });

  it("are read from the version before when the newest was cut short", async () => {
    await savePrefs(list);
    await savePrefs({ ...list, videoMuted: true });
    disk.set(PREFS, '{"view":');
    expect(await loadPrefs()).toEqual(list);
    expect(prefsUnreadable()).toBe(false);
  });

  it("are never written over with defaults when no version can be read", async () => {
    disk.set(PREFS, "{");
    expect(await loadPrefs()).toEqual(DEFAULT_PREFS);
    expect(prefsUnreadable()).toBe(true);
    await savePrefs(DEFAULT_PREFS);
    expect(disk.get(PREFS)).toBe("{");
  });

  it("end as the last of two quick changes", async () => {
    let open: () => void = () => {};
    gate.hold = new Promise((resolve) => (open = resolve));
    const first = savePrefs(list);
    const second = savePrefs({ ...list, videoMuted: true });
    open();
    await Promise.all([first, second]);
    expect(await loadPrefs()).toEqual({ ...list, videoMuted: true });
    expect([...disk.keys()].some((name) => name.endsWith(".next"))).toBe(false);
  });

  it("don't come back when a write ends after everything was forgotten", async () => {
    let open: () => void = () => {};
    gate.hold = new Promise((resolve) => (open = resolve));
    const late = savePrefs(list);
    await Promise.resolve();
    await Promise.resolve();
    expect(disk.size).toBe(1);
    forgetSavedFiles();
    open();
    await late;
    expect([...disk.keys()]).toEqual([]);
  });
});
