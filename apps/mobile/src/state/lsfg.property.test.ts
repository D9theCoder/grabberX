/** The LSFG shaders on the phone, for any order of what the user and the PC can do. */
import { afterEach, expect, vi } from "vitest";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { LSFG4_OLD_PC, LSFG_VERSIONS } from "@grabberx/shared/lib/lsfg";
import type { LsfgVersion } from "@grabberx/shared/lib/lsfg";
import { RIFE_OLD_PC } from "@grabberx/shared/lib/rife";
import { fc, holds } from "@grabberx/shared/testing/property";

const disk = new Map<string, string>();

vi.mock("expo-file-system", () => {
  const join = (parts: (string | { uri: string })[]) => parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get exists() {
      return disk.has(this.uri);
    }
    delete() {
      if (!disk.delete(this.uri)) throw new Error("not there");
    }
    async move(to: File) {
      disk.set(to.uri, disk.get(this.uri)!);
      disk.delete(this.uri);
      this.uri = to.uri;
    }
    static async downloadFileAsync(uri: string, to: File) {
      const answer = await fetch(uri);
      if (!answer.ok) throw new Error("not sent");
      disk.set(to.uri, await answer.text());
      return to;
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get exists() {
      return [...disk.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const uri of [...disk.keys()]) if (uri.startsWith(`${this.uri}/`)) disk.delete(uri);
    }
    list() {
      return [...disk.keys()].filter((uri) => uri.startsWith(`${this.uri}/`)).map((uri) => new File(uri));
    }
  }
  return { File, Directory, Paths: { document: "file:///doc" } };
});
/** What the native side made on the phone itself, by the names it gives the files. */
const own = new Map<string, string>();
vi.mock("../../modules/smooth-motion", () => ({
  importsLsfg: true,
  importedLsfg: () => [...own.keys()],
  importLsfg: async (uri: string) => {
    const versions = /^content:\/\/([^/]*)\/(\d)$/.exec(uri);
    if (!versions?.[1]) return { error: "This isn't Lossless.dll." };
    own.clear();
    for (const each of versions[1].split(",")) own.set(`/no_backup/lsfg/${each === "4" ? "4-" : ""}${versions[2]!.padStart(16, "a")}.bin`, `own ${each}, file ${versions[2]}`);
    return { paths: [...own.keys()] };
  },
  removeImportedLsfg: async () => own.clear(),
}));
vi.mock("react", () => ({ useSyncExternalStore: (_: unknown, read: () => unknown) => read(), useEffect: () => {}, useState: (first: unknown) => [first, () => {}] }));

afterEach(() => vi.unstubAllGlobals());

interface Pc {
  /** From before LSFG 4: it reads no version, and says none. */
  old: boolean;
  away: boolean;
  /** Which update of Lossless Scaling it has, and whether LSFG 4 is in it. */
  dll: number;
  has4: boolean;
}

/** What the PC's route answers, as `onSmoothLsfg` does now and did before there was a choice. */
function answerOf(pc: Pc, url: string): Response {
  if (pc.away) throw new TypeError("Network request failed");
  const { searchParams } = new URL(url);
  const version = pc.old ? "3.1" : (searchParams.get("version") ?? "3.1");
  if (version === "4" && !pc.has4) return Response.json({ ok: false, error: "This copy has no LSFG 4." }, { status: 404 });
  if (searchParams.get("bundle") === "1") return new Response(`shaders of ${version}, update ${pc.dll}`);
  const id = `${version === "4" ? "4" : "3"}${String(pc.dll).padStart(15, "0")}`;
  return Response.json(pc.old ? { ok: true, id } : { ok: true, id, version });
}

type Event = { kind: "import"; versions: LsfgVersion[]; file: number } | { kind: "remove" } | { kind: "sync"; version: LsfgVersion } | { kind: "both" } | { kind: "unpair" } | { kind: "restart" } | { kind: "pc"; pc: Pc };
const version = fc.constantFrom(...LSFG_VERSIONS);
const pcs = fc.record({ old: fc.boolean(), away: fc.boolean(), dll: fc.nat(2), has4: fc.boolean() });
const events = fc.array(
  fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant("sync" as const), version }) },
    fc.constantFrom<Event>({ kind: "both" }, { kind: "unpair" }, { kind: "restart" }, { kind: "remove" }),
    // None of them: a file that isn't the library.
    { weight: 2, arbitrary: fc.record({ kind: fc.constant("import" as const), versions: fc.subarray([...LSFG_VERSIONS]), file: fc.nat(2) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant("pc" as const), pc: pcs }) },
  ),
  { minLength: 1, maxLength: 12 },
);

const session = { baseUrl: "http://pc.test", token: "t" };
const CAN: Pc = { old: false, away: false, dll: 1, has4: true };

holds("the phone never takes one version's shaders for the other's, keeps both, puts its own first, and leaves nothing of the PC's after unpairing", [events], async (history: Event[]) => {
  disk.clear();
  own.clear();
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let pc = CAN;
  vi.stubGlobal("fetch", async (url: string) => answerOf(pc, url));
  let phone = await import("./lsfg");
  /** What each version's file must hold: the newest the PC could give. */
  const due = new Map<LsfgVersion, string>();
  /** As that, of what was made on the phone. */
  const mine = new Map<LsfgVersion, string>();
  const expectSynced = (asked: LsfgVersion) => {
    if (mine.has(asked)) return expect(phone.useLsfg(asked)).toMatchObject({ imported: true, fetching: false });
    if (!pc.away && (asked === "3.1" || (!pc.old && pc.has4))) due.set(asked, `shaders of ${asked}, update ${pc.dll}`);
    const { path, error, fetching } = phone.useLsfg(asked);
    expect(fetching).toBe(false);
    if (path === null) expect(error).not.toBeNull();
    // A PC from before LSFG 4 would send 3.1's: the phone says what to do instead of running them as 4.
    if (path === null && asked === "4" && pc.old && !pc.away) expect(error).toBe(LSFG4_OLD_PC);
  };
  for (const event of history) {
    if (event.kind === "pc") pc = event.pc;
    else if (event.kind === "sync") {
      await phone.syncLsfg(session, event.version);
      expectSynced(event.version);
    } else if (event.kind === "both") {
      await Promise.all(LSFG_VERSIONS.map((each) => phone.syncLsfg(session, each)));
      LSFG_VERSIONS.forEach(expectSynced);
    } else if (event.kind === "import") {
      const error = await phone.importLibrary(`content://${event.versions.join(",")}/${event.file}`);
      expect(error === null).toBe(event.versions.length > 0);
      if (event.versions.length > 0) mine.clear();
      for (const each of event.versions) mine.set(each, `own ${each}, file ${event.file}`);
    } else if (event.kind === "remove") {
      await phone.removeImported();
      mine.clear();
    } else if (event.kind === "unpair") {
      phone.forgetLsfg();
      due.clear();
      expect([...disk.keys()]).toEqual([]);
    } else {
      vi.resetModules();
      phone = await import("./lsfg");
    }
    for (const each of LSFG_VERSIONS) {
      const path = phone.lsfgShaders(each);
      expect(path === null ? undefined : (own.get(path) ?? disk.get(`file://${path}`))).toBe(mine.get(each) ?? due.get(each));
      expect(phone.useLsfg(each).imported).toBe(mine.has(each));
    }
    expect(disk.size).toBe(due.size);
  }
}, { runs: 200, examples: [[[{ kind: "sync", version: "3.1" }, { kind: "pc", pc: { ...CAN, old: true } }, { kind: "sync", version: "4" }]], [[{ kind: "both" }, { kind: "pc", pc: { ...CAN, dll: 2 } }, { kind: "sync", version: "4" }, { kind: "restart" }]]] });

holds("shaders a phone held before there was a choice are 3.1's, and need no PC", [fc.stringMatching(/^[0-9a-f]{16}$/)], async (id) => {
  disk.clear();
  own.clear();
  vi.resetModules();
  disk.set(`file:///doc/lsfg/${id}.bin`, "old");
  const phone = await import("./lsfg");
  expect(phone.lsfgShaders("3.1")).toBe(`/doc/lsfg/${id}.bin`);
  expect(phone.lsfgShaders("4")).toBeNull();
});

holds("a phone app and a PC of different ages never make one version under the other's name", [version, fc.boolean()], async (lsfgVersion, old) => {
  const { fetchPhoneSmooth } = await import("../core/api");
  const { algorithmOf } = await import("@grabberx/shared/lib/interpolation");
  const method = algorithmOf(interpolationSettingsSchema.parse({ engine: "lsfg", lsfgVersion }));
  // A PC from before LSFG 4 knows these methods and refuses any other, without a reason a person can use.
  const known = ["search", "nvof", "lsfg", "rife", "ema", ...(old ? [] : ["lsfg4"])];
  const pc = async (url: string) =>
    known.includes(new URL(url).searchParams.get("method")!) ? Response.json({ ok: true, needed: true, duration: 1, saved: null }) : Response.json({ ok: false, error: "That request wasn't valid." }, { status: 400 });
  const ask = { account: "a", path: "b.mp4", method, target: "60", match: "1", screen: "120" } as const;
  const answer = await fetchPhoneSmooth(session, ask, 1, pc as unknown as typeof fetch);
  expect(answer).toEqual(old && lsfgVersion === "4" ? { ok: false, error: LSFG4_OLD_PC } : { ok: true, needed: true, duration: 1, saved: null });
});

holds("RIFE asked of a PC from before it says that the PC needs an update, never that the request was wrong", [fc.boolean()], async (old) => {
  const { fetchPhoneSmooth } = await import("../core/api");
  const pc = async () => (old ? Response.json({ ok: false, error: "That request wasn't valid." }, { status: 400 }) : Response.json({ ok: true, needed: false }));
  const ask = { account: "a", path: "b.mp4", method: "rife4", target: "60", match: "1", screen: "120" } as const;
  expect(await fetchPhoneSmooth(session, ask, 1, pc as unknown as typeof fetch)).toEqual(old ? { ok: false, error: RIFE_OLD_PC } : { ok: true, needed: false });
});
