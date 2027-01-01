import type { AlgorithmChoice, InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { PhoneSpeedLimit } from "@grabberx/shared/lib/phone-smooth";
import { DEVICE_PERMISSION_ORDER } from "@grabberx/shared/lib/mobile-actions";
import type { PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import type { SizeRange } from "@grabberx/shared/lib/storage";
import type { ViewScore } from "@grabberx/shared/lib/view-score";
import { File, Paths, Directory, DownloadTask } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { fileNames, fileNamesAsync, transferFile } from "../../modules/system";
import { localFileName } from "../core/file-name";
import type { CopyWinner } from "../core/smooth-copies";
import { smoothFileSource } from "../core/api";
import type { Session } from "../core/api";
import { parseGlassSettings } from "../core/glass-settings";
import type { GlassSettings } from "../core/glass-settings";
import { LIST_SORTS, COLUMN_CHOICES, parseAlbumTransition, parseHomeColumns, parsePinchMode, parseSeenAlbums, parseViews } from "../core/library";
import type { AlbumTransition, LibrarySort, Columns, HomeColumns, PinchMode, SeenAlbum } from "../core/library";
import { changesSince, parseListing, serializeChanges, serializeListing, withChanges } from "../core/listing";
import type { Listing } from "../core/listing";
import { parseLook } from "../core/look";
import type { Look } from "../core/look";
import { HISTORY_FILTERS } from "../core/runs";
import type { HistoryFilter } from "../core/runs";
import { DEFAULT_KEEP, parseKeep } from "../core/keep";
import type { KeepPrefs } from "../core/keep";
import type { KeepStore } from "../core/keep-engine";
import { NO_THUMBS } from "../core/thumb-engine";
import type { ThumbPrefs, ThumbStore } from "../core/thumb-engine";
import { driveCopyOf } from "../core/drive-files";
import { parseUpdateWith } from "../core/update-with";
import type { UpdateWith } from "../core/update-with";
import { AWAY_UPDATES } from "../core/away-schedule";
import type { AwayUpdates } from "../core/away-schedule";
import { NO_PENDING, parsePendingFavorites } from "../core/pending-favorites";
import type { PendingFavorites } from "../core/pending-favorites";
import { parseNewPosts } from "../core/new-posts";
import type { NewPosts } from "../core/new-posts";
import { ANSWER_NAMES } from "../core/kept-answers";
import type { AnswerName } from "../core/kept-answers";
import { isWholeHere, wholeSource } from "./keep";

const SESSION_KEY = "grabberx.session";
const listingFile = () => new File(Paths.document, "listing.json");
/** What changed since `listing.json` was written. Only the two together are the list. */
const listingChangesFile = () => new File(Paths.document, "listing-changes.json");
const prefsFile = () => new File(Paths.document, "prefs.json");
const pendingFavoritesFile = () => new File(Paths.document, "pending-favorites.json");
const queueFile = () => new File(Paths.document, "pc-queue.json");
const newPostsFile = () => new File(Paths.document, "new-posts.json");
/** Copies of photos and videos that wait for the PC. */
export const outboxDir = () => new Directory(Paths.document, "outbox");
const captionsDir = () => new Directory(Paths.document, "captions");
/** What posts say, by account. */
export const captionFile = (name: string) => new File(captionsDir(), `${name}.json`);
export const captionStampsFile = () => captionFile("stamps");
export const deleteCaptionFile = (name: string) => deleteKept(captionFile(name));
const looksDir = () => new Directory(Paths.document, "looks");
/** What an account's pictures look like, as the PC sent it (`looks-file.ts`). */
export const looksFile = (name: string) => new File(looksDir(), name);
export const looksStampsFile = () => looksFile("stamps.json");
export const deleteLooksFile = (name: string) => deleteKept(looksFile(name));
export async function downloadLooks(name: string, { uri, headers }: { uri: string; headers: Record<string, string> }): Promise<void> {
  const started = generation;
  const part = new File(looksDir(), `${name}.part`);
  if (!looksDir().exists) looksDir().create({ intermediates: true });
  await File.downloadFileAsync(uri, part, { headers, idempotent: true });
  if (started !== generation) return void part.delete();
  const file = looksFile(name);
  if (file.exists) file.delete();
  part.move(file);
}

/** The files in `dir`, which downloads write into, or in the app's own folder of captions for null. */
export function captionNoteFiles(dir: string | null): File[] {
  const folder = dir === null ? captionsDir() : new Directory(`file://${dir}`);
  return folder.exists ? folder.list().filter((entry) => entry instanceof File) : [];
}
/** What the PC answered last, by what was asked. */
export const answerFile = (name: AnswerName) => new File(Paths.document, `pc-${name}.json`);

export interface Prefs {
  /** Covers or a list of accounts, as the PC's Library. */
  view: "grid" | "list";
  sort: LibrarySort;
  /** When each album was last opened on this phone, by folder name. */
  openedAt: Record<string, number>;
  /** How much each album is looked at on this phone, for "Most viewed", by folder name. */
  views: Record<string, ViewScore>;
  /**
   * What each album held when it was last opened or left, by folder name: more or newer files mark it new. Null until
   * the first list after pairing (or after the update that brought it) notes every album there as seen.
   */
  seen: Record<string, SeenAlbum> | null;
  /** Which thumbnails this phone saves (Settings → Storage → Thumbnails). */
  thumbs: ThumbPrefs;
  /** How many tiles across an album's grid. */
  columns: Columns;
  /** How many album covers across the Library's grid. */
  homeColumns: HomeColumns;
  /** How a pinch changes a grid's column count (Settings → General). */
  pinchMode: PinchMode;
  /** How an album opens from the Library or Offline (Settings → General). */
  albumTransition: AlbumTransition;
  historyFilter: HistoryFilter;
  videoAutoplay: boolean;
  videoMuted: boolean;
  /** A post with several files is one tile. */
  groupPosts: boolean;
  /** Saving waits while Android's Battery Saver is on. */
  pauseOnBatterySaver: boolean;
  /** A small phone mark on tiles whose file is kept on this phone. */
  phoneBadge: boolean;
  /** Saving waits for a charger. */
  onlyWhenCharging: boolean;
  /** Saving waits for a network that isn't metered. */
  onlyUnmetered: boolean;
  /** Saving goes on with the app off the screen, and new files are looked for with it closed (`state/saving.ts`). */
  saveInBackground: boolean;
  /** What this phone keeps whole by itself (Settings → Storage → Kept files). */
  keep: KeepPrefs;
  /** Whether the PC let this phone change favorites when it last answered, for while it is away. Null before it ever did. */
  mayFavorite: boolean | null;
  /** All it let this phone do then, for changes that wait for it. Null before it ever answered this version. */
  mayDo: readonly PhonePermission[] | null;
  /** Which of the two updates accounts when asked on this phone (Settings → Downloads). */
  updateWith: UpdateWith;
  /** Whether this phone keeps the PC's schedule while the PC is away, and over which network. */
  awayUpdates: AwayUpdates;
  /** The person removed Google Drive from this phone (Settings → Storage), so it isn't fetched again though the PC allows it. */
  driveOff: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  view: "grid",
  sort: "opened",
  openedAt: {},
  views: {},
  seen: null,
  thumbs: NO_THUMBS,
  columns: 3,
  homeColumns: 2,
  pinchMode: "live",
  albumTransition: "flight",
  historyFilter: "all",
  videoAutoplay: false,
  videoMuted: false,
  groupPosts: true,
  pauseOnBatterySaver: true,
  phoneBadge: true,
  onlyWhenCharging: false,
  onlyUnmetered: false,
  saveInBackground: true,
  keep: DEFAULT_KEEP,
  mayFavorite: null,
  mayDo: null,
  updateWith: "auto",
  awayUpdates: "off",
  driveOff: false,
};

/**
 * The app's settings back at their defaults. What the person chose to have on this phone isn't a setting of the app and
 * stays, or a reset would delete files; so does what they have seen and opened.
 */
export const resetPrefs = (prefs: Prefs): Prefs => ({
  ...DEFAULT_PREFS,
  openedAt: prefs.openedAt,
  views: prefs.views,
  seen: prefs.seen,
  thumbs: prefs.thumbs,
  keep: { ...prefs.keep, workers: DEFAULT_KEEP.workers },
  mayFavorite: prefs.mayFavorite,
  mayDo: prefs.mayDo,
  driveOff: prefs.driveOff,
});

/** The saved session couldn't be read (a keystore error), which says nothing of whether the phone is paired. */
let sessionFailed = false;

export const sessionUnreadable = () => sessionFailed;

export async function loadSession(): Promise<Session | null> {
  try {
    const value = JSON.parse((await SecureStore.getItemAsync(SESSION_KEY)) ?? "null") as Partial<Session> | null;
    sessionFailed = false;
    if (!value?.baseUrl || !value.token) return null;
    return { baseUrl: value.baseUrl, token: value.token, ...(typeof value.pin === "string" ? { pin: value.pin } : {}) };
  } catch (error) {
    sessionFailed = true;
    console.warn("Couldn't read the saved pairing.", error);
    return null;
  }
}

export function saveSession(session: Session): Promise<void> {
  return SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
}

async function read(file: File): Promise<string | null> {
  try {
    return file.exists ? await file.text() : null;
  } catch {
    return null;
  }
}

/** Beside a kept file: the next version while it is written, and the one before it. */
const NEXT = ".next";
const BEFORE = ".before";

const besides = (file: File): [file: File, next: File, before: File] => [
  file,
  new File(file.parentDirectory, `${file.name}${NEXT}`),
  new File(file.parentDirectory, `${file.name}${BEFORE}`),
];

/**
 * Swaps a fully written `.next` in for the file, keeping the old one as `.before`. Android's write empties the file
 * before it writes, so writing over the file itself leaves it empty or cut short when the app is killed or the disk is
 * full partway. At every moment one of the three holds a whole version, and `readKept` finds it.
 */
function swapIn(file: File): void {
  const [, next, before] = besides(file);
  if (file.exists) {
    if (before.exists) before.delete();
    new File(file.uri).rename(before.name);
  }
  next.rename(file.name);
}

/** The last write of each file, by uri: two at once would share one `.next`. */
const writing = new Map<string, Promise<void>>();
/** Raised when the saved files are forgotten, so a write from before can't bring one back. */
let generation = 0;

function write(file: File, text: string): Promise<void> {
  const started = generation;
  const job = (writing.get(file.uri) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (started !== generation) return;
      const [, next] = besides(file);
      if (!next.exists) next.create({ intermediates: true });
      await next.write(text);
      if (started === generation) swapIn(file);
      else if (next.exists) next.delete();
    });
  writing.set(file.uri, job);
  return job;
}

/** Written at once, the same way as `write`. */
function writeSyncKept(file: File, text: string): void {
  const [, next] = besides(file);
  if (!next.exists) next.create({ intermediates: true });
  next.writeSync(text);
  swapIn(file);
}

/**
 * What `parse` makes of the newest whole version of a kept file: the file, else a `.next` written whole but not yet
 * swapped in, else the one before. `missing` when none is there, `damaged` when some are but none can be read.
 */
export async function readKept<T>(file: File, parse: (text: string) => T): Promise<{ kind: "data"; value: T } | { kind: "missing" } | { kind: "damaged" }> {
  let found = false;
  for (const candidate of besides(file)) {
    const text = await read(candidate);
    if (text === null) continue;
    found = true;
    try {
      return { kind: "data", value: parse(text) };
    } catch {
      // The next one may be whole.
    }
  }
  return found ? { kind: "damaged" } : { kind: "missing" };
}

function readKeptSync<T>(file: File, parse: (text: string) => T): { kind: "data"; value: T } | { kind: "missing" } | { kind: "damaged" } {
  let found = false;
  for (const candidate of besides(file)) {
    let text: string;
    try {
      if (!candidate.exists) continue;
      text = candidate.textSync();
    } catch {
      continue;
    }
    found = true;
    try {
      return { kind: "data", value: parse(text) };
    } catch {
      // The next one may be whole.
    }
  }
  return found ? { kind: "damaged" } : { kind: "missing" };
}

function deleteKept(file: File): void {
  for (const candidate of besides(file)) if (candidate.exists) candidate.delete();
}

/** The list `listing.json` holds now, which the changes are counted from. */
let wholeListing: Listing | null = null;
let savingListing: Promise<void> = Promise.resolve();

export async function loadListing(): Promise<Listing | null> {
  await savingListing.catch(() => {});
  const [found, changes] = await Promise.all([
    readKept(listingFile(), (text) => {
      const listing = parseListing(text);
      if (!listing) throw new Error("Not a listing.");
      return listing;
    }),
    readKept(listingChangesFile(), (text) => {
      JSON.parse(text);
      return text;
    }),
  ]);
  wholeListing = found.kind === "data" ? found.value : null;
  return wholeListing && withChanges(wholeListing, changes.kind === "data" ? changes.value : null);
}

/** Writes what changed since the list was last written whole, or all of it when that is most of it. */
export function saveListing(listing: Listing): Promise<void> {
  const started = generation;
  savingListing = savingListing
    .catch(() => {})
    .then(async () => {
      if (started !== generation) return;
      const changes = wholeListing && changesSince(wholeListing, listing);
      if (wholeListing && changes) return write(listingChangesFile(), serializeChanges(wholeListing, listing, changes));
      await write(listingFile(), serializeListing(listing));
      if (started !== generation) return;
      wholeListing = listing;
      // After it: until then they belong to a list that is gone, and are not read.
      deleteKept(listingChangesFile());
    });
  return savingListing;
}

/**
 * True when `prefs.json` is on the phone but no version of it can be read. The phone then never writes defaults over it,
 * and nothing kept by choice is let go of, since what was chosen isn't known.
 */
let prefsProtected = false;

export const prefsUnreadable = () => prefsProtected;

/** Prefs as saved, with anything missing or not understood at its default. Throws on text that isn't JSON. */
export function parsePrefs(text: string): Prefs {
  const value = (JSON.parse(text) ?? {}) as Partial<Prefs>;
  if (typeof value !== "object") throw new Error("Not prefs.");
  return {
    view: value.view === "list" ? "list" : DEFAULT_PREFS.view,
    sort: LIST_SORTS.some((sort) => sort.value === value.sort) ? value.sort! : DEFAULT_PREFS.sort,
    openedAt: value.openedAt ?? {},
    views: parseViews(value.views),
    seen: parseSeenAlbums(value.seen),
    thumbs: {
      keepUp: typeof value.thumbs?.keepUp === "boolean" ? value.thumbs.keepUp : null,
      saving: value.thumbs?.saving === true,
    },
    columns: COLUMN_CHOICES.find((choice) => choice === value.columns) ?? DEFAULT_PREFS.columns,
    homeColumns: parseHomeColumns(value.homeColumns),
    pinchMode: parsePinchMode(value.pinchMode),
    albumTransition: parseAlbumTransition(value.albumTransition),
    historyFilter: HISTORY_FILTERS.find((item) => item.value === value.historyFilter)?.value ?? DEFAULT_PREFS.historyFilter,
    videoAutoplay: value.videoAutoplay === true,
    videoMuted: value.videoMuted === true,
    groupPosts: value.groupPosts !== false,
    pauseOnBatterySaver: value.pauseOnBatterySaver !== false,
    phoneBadge: value.phoneBadge !== false,
    onlyWhenCharging: value.onlyWhenCharging === true,
    onlyUnmetered: value.onlyUnmetered === true,
    saveInBackground: value.saveInBackground !== false,
    keep: parseKeep(value.keep),
    mayFavorite: typeof value.mayFavorite === "boolean" ? value.mayFavorite : null,
    mayDo: Array.isArray(value.mayDo) ? DEVICE_PERMISSION_ORDER.filter((permission) => (value.mayDo as unknown[]).includes(permission)) : null,
    updateWith: parseUpdateWith(value.updateWith),
    awayUpdates: AWAY_UPDATES.find((choice) => choice.value === value.awayUpdates)?.value ?? DEFAULT_PREFS.awayUpdates,
    driveOff: value.driveOff === true,
  };
}

export async function loadPrefs(): Promise<Prefs> {
  const found = await readKept(prefsFile(), parsePrefs);
  prefsProtected = found.kind === "damaged";
  if (found.kind === "data") return found.value;
  if (prefsProtected) console.warn("Couldn't read preferences; keeping prefs.json untouched.");
  return DEFAULT_PREFS;
}

export function savePrefs(prefs: Prefs): Promise<void> {
  if (prefsProtected) return Promise.resolve();
  return write(prefsFile(), JSON.stringify(prefs));
}

export async function forgetEverything(): Promise<void> {
  prefsProtected = false;
  await SecureStore.deleteItemAsync(SESSION_KEY);
  forgetSavedFiles();
}

/** The list, prefs and waiting favorites of a pairing, for unpairing and for one that was cut short. */
export function forgetSavedFiles(): void {
  prefsProtected = false;
  generation += 1;
  wholeListing = null;
  for (const dir of [captionsDir(), looksDir(), outboxDir()]) if (dir.exists) dir.delete();
  for (const file of [listingFile(), listingChangesFile(), prefsFile(), pendingFavoritesFile(), newPostsFile(), queueFile(), new File(Paths.document, "outbox.json"), new File(Paths.document, "away-schedule.json"), ...ANSWER_NAMES.map(answerFile)]) deleteKept(file);
}

// Their own files: the look belongs to the app, so unpairing doesn't reset it.
const lookFile = () => new File(Paths.document, "look.txt");
const glassFile = () => new File(Paths.document, "glass.json");

/** What `parse` makes of the file's text, or of nothing when it is missing or can't be read. */
function readNow<T>(file: File, parse: (text: string | null) => T): T {
  const found = readKeptSync(file, parse);
  return found.kind === "data" ? found.value : parse(null);
}

function writeNow(file: File, text: string): void {
  try {
    writeSyncKept(file, text);
  } catch (error) {
    console.warn(`Couldn't keep ${file.name}.`, error);
  }
}

export const loadPendingFavorites = (): PendingFavorites => readNow(pendingFavoritesFile(), parsePendingFavorites);

/** Written at once: Android may end the app right after a star is pressed, and unpairing must find nothing still to write. */
export function savePendingFavorites(pending: PendingFavorites): void {
  if (pending.length > 0) return writeNow(pendingFavoritesFile(), JSON.stringify(pending));
  try {
    deleteKept(pendingFavoritesFile());
  } catch (error) {
    console.warn("Couldn't clear the waiting favorites.", error);
    writeNow(pendingFavoritesFile(), JSON.stringify(NO_PENDING));
  }
}

/** The newest whole version of a file kept on the phone; null when there is none. */
export const readFileNow = (file: File): string | null => readNow(file, (text) => text);
/** Written off the thread that draws the app, and not at all once the phone is unpaired. */
export const writeFileSoon = (file: File, text: string): Promise<void> => write(file, text);

export const loadNewPosts = (): NewPosts => readNow(newPostsFile(), parseNewPosts);
export const saveNewPosts = (state: NewPosts): void => writeNow(newPostsFile(), JSON.stringify(state));

export const loadLook = (): Look => readNow(lookFile(), parseLook);

export const saveLook = (look: Look) => writeNow(lookFile(), look);

export const loadGlass = (): GlassSettings => readNow(glassFile(), parseGlassSettings);

export const saveGlass = (settings: GlassSettings) => writeNow(glassFile(), JSON.stringify(settings));

/** Reads a protected document file synchronously with `.next`/`.before` fallback. */
export function readDocNow<T>(name: string, parse: (text: string | null) => T): T {
  return readNow(new File(Paths.document, name), parse);
}

/** Writes a protected document file synchronously through `.next`/`.before`. */
export function writeDocNow(name: string, text: string): void {
  writeNow(new File(Paths.document, name), text);
}

/** The room played videos may take, in MB. Its own file: the player's cache is set before anything else is read. */
export const DEFAULT_VIDEO_ROOM_MB = 512;
export const VIDEO_ROOM: SizeRange = { minMB: 128, maxMB: 51_200 };
const videoRoomFile = () => new File(Paths.document, "video-room.txt");

export const loadVideoRoom = (): number =>
  readNow(videoRoomFile(), (text) => {
    const saved = Number(text ?? "");
    return Number.isInteger(saved) && saved >= VIDEO_ROOM.minMB && saved <= VIDEO_ROOM.maxMB ? saved : DEFAULT_VIDEO_ROOM_MB;
  });

export const saveVideoRoom = (mb: number) => writeNow(videoRoomFile(), String(mb));

export type KeepPlayedOn = "any" | "wifi";

/** When this phone keeps the videos it smooths itself: never, only while plugged in, or whenever it can. */
export type KeepPhoneSmoothed = "off" | "charging" | "always";

export interface Smooth {
  on: boolean;
  settings: InterpolationSettings;
  /** The PC makes the frames and sends the video, instead of this phone. */
  pc: boolean;
  /** What the PC makes them with. */
  pcMethod: AlgorithmChoice;
  /** The most frames a second of video that slow motion is given, on this phone or from the PC. */
  speedLimit: PhoneSpeedLimit;
  /** Each of the PC's smoothed videos that is played is kept whole on this phone, under its own limit. */
  keepPlayed: boolean;
  /** Which networks those are fetched over: any, or only one that isn't metered (Wi-Fi, mostly). */
  keepPlayedOn: KeepPlayedOn;
  /** Whether videos this phone smooths itself are saved to cache (live-captured as they play, zero extra GPU pass). */
  keepPhoneLive: boolean;
  /** When an incomplete phone-smoothed video is finished in the background after playback stops. */
  keepPhone: KeepPhoneSmoothed;
  /** Which copy stays when the PC and this phone each have one of a video. Copies cached on purpose always stay. */
  copyWinner: CopyWinner;
}


// In the app's documents, not its cache, which Android may empty when the phone runs short of space.
const root = () => new Directory(Paths.document, "offline");

/** The saved thumbnails, and the files this phone keeps whole by itself. */
type StoreFolder = "thumbs" | "kept";

// These calls block the thread that draws the app, so what can be remembered is asked once.
const made = new Map<StoreFolder, Directory>();
const bases = new Map<StoreFolder, string>();

// Apart from the thumbnails, so clearing those leaves what was kept here by choice.
const keptRoot = () => new Directory(Paths.document, "kept");
const directoryOf = (folder: StoreFolder) => (folder === "kept" ? keptRoot() : new Directory(root(), folder));
/** Beside the kept files, so unpairing and Clear take it with them. */
const keptNotesFile = () => new File(directoryOf("kept"), "notes.json");

function folderOf(folder: StoreFolder): Directory {
  let directory = made.get(folder);
  if (!directory) {
    directory = directoryOf(folder);
    if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
    made.set(folder, directory);
  }
  return directory;
}

/** Asked for every tile on screen, so it is plain text work. */
function uriOf(folder: StoreFolder, name: string): string {
  let base = bases.get(folder);
  if (!base) {
    const uri = directoryOf(folder).uri;
    base = uri.endsWith("/") ? uri : `${uri}/`;
    bases.set(folder, base);
  }
  return `${base}${name}`;
}

const fileOf = (folder: StoreFolder, name: string) => new File(folderOf(folder), name);

// Not `list()`: it builds a native File object for every entry, which takes seconds for thousands of thumbnails.
function listFolder(folder: StoreFolder): string[] {
  const directory = folderOf(folder);
  return fileNames(directory.uri) ?? directory.listAsRecords().map(({ uri }) => uri.slice(uri.lastIndexOf("/") + 1));
}

function sizeOf(folder: StoreFolder, name: string): number {
  const file = fileOf(folder, name);
  return file.exists ? file.size : 0;
}

async function transferInto(folder: StoreFolder, name: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<number> {
  if (transferFile) {
    folderOf(folder);
    return transferFile(url, uriOf(folder, name), headers, signal);
  }
  const file = fileOf(folder, name);
  const from = file.exists ? file.size : 0;
  // On Android a paused download is only "how many bytes there are", so one cut off by a restart continues too.
  const task =
    from > 0
      ? DownloadTask.fromSavable({ url, fileUri: file.uri, isDirectory: false, headers, resumeData: String(from) }, { signal })
      : File.createDownloadTask(url, file, { headers, signal });
  await (from > 0 ? task.resumeAsync() : task.downloadAsync());
  return fileOf(folder, name).size;
}

function renameIn(folder: StoreFolder, name: string, to: string): void {
  const target = fileOf(folder, to);
  if (target.exists) target.delete();
  fileOf(folder, name).rename(to);
}

function removeFrom(folder: StoreFolder, name: string): void {
  const file = fileOf(folder, name);
  if (file.exists) file.delete();
}

/** Directory listings and notes read off the JS thread during startup so engine loads don't block the launch screen. */
export interface PreloadedStores {
  thumbs?: string[];
  kept?: string[];
  keptNotes?: string | null;
}

async function listFolderAsync(folder: StoreFolder): Promise<string[] | undefined> {
  const names = await fileNamesAsync(directoryOf(folder).uri);
  return names ?? undefined;
}

export async function preloadStoreFolders(): Promise<PreloadedStores> {
  const [thumbs, kept, notesFound] = await Promise.all([
    listFolderAsync("thumbs").catch(() => undefined),
    listFolderAsync("kept").catch(() => undefined),
    readKept(keptNotesFile(), (text) => text).catch(() => ({ kind: "missing" as const })),
  ]);
  return {
    ...(thumbs ? { thumbs } : {}),
    ...(kept ? { kept } : {}),
    keptNotes: notesFound.kind === "data" ? notesFound.value : null,
  };
}

export const thumbStore: ThumbStore = {
  list: () => listFolder("thumbs"),
  transfer: (name, url, headers, signal) => transferInto("thumbs", name, url, headers, signal),
  rename: (name, to) => renameIn("thumbs", name, to),
  remove: (name) => removeFrom("thumbs", name),
  uri: (name) => uriOf("thumbs", name),
  freeBytes: () => Paths.availableDiskSpace,
};

/** Whole files kept by this phone, beside the thumbnails, so unpairing and Clear take them with the rest. */
export const keepStore: KeepStore = {
  list: () => listFolder("kept"),
  size: (name) => sizeOf("kept", name),
  transfer: (name, url, headers, signal) => transferInto("kept", name, url, headers, signal),
  // Google Drive's files come through this app's own provider, which decrypts them as they are read.
  async copyFrom(uri, name) {
    const target = fileOf("kept", name);
    if (target.exists) target.delete();
    await new File(uri).copy(target);
    return sizeOf("kept", name);
  },
  rename: (name, to) => renameIn("kept", name, to),
  remove: (name) => removeFrom("kept", name),
  uri: (name) => uriOf("kept", name),
  freeBytes: () => Paths.availableDiskSpace,
  readNotes: () => readNow(keptNotesFile(), (text) => text),
  writeNotes(text) {
    if (text === null) deleteKept(keptNotesFile());
    else {
      folderOf("kept");
      writeSyncKept(keptNotesFile(), text);
    }
  },
};

/** Where each kind of stored data is, for its size. Deleting goes through what owns it. */
export const storedFolders = () => ({
  thumbs: root().uri,
  pictures: new Directory(Paths.cache, "image_manager_disk_cache").uri,
  played: new Directory(Paths.cache, "ExpoVideoCache").uri,
});

export const listingBytes = (): number =>
  [...besides(listingFile()), ...besides(listingChangesFile())].reduce((sum, file) => sum + (file.exists ? file.size : 0), 0);

export function wipeThumbs(): void {
  const directory = root();
  if (directory.exists) directory.delete();
  made.delete("thumbs");
}

/** The offline copies the PC used to make by itself (ADR-40), left on a phone that had them. */
export function wipeOldCopies(): void {
  const directory = new Directory(root(), "copies");
  if (directory.exists) directory.delete();
}

/** For unpairing: the files kept by choice go too. */
export function wipeKeptFiles(): void {
  const directory = keptRoot();
  if (directory.exists) directory.delete();
  made.delete("kept");
}

const exportRoot = () => new Directory(Paths.cache, "export");

/** Removes what earlier saves and shares left behind. */
export function clearExports(): void {
  const directory = exportRoot();
  if (directory.exists) directory.delete();
}

/** Copies the original, from this phone, Google Drive or the PC, under its own name, which is the name the gallery or the other app shows. */
async function fetchOriginal(session: Session, file: OfflineIndexFile, slot: number): Promise<File> {
  const directory = new Directory(exportRoot(), String(slot));
  directory.create({ intermediates: true, idempotent: true });
  const { uri, headers } = wholeSource(session, file);
  // The name comes from the PC's listing, so it is kept inside the export folder whatever it says.
  const name = localFileName(file.filename);
  if (uri.startsWith("file:")) {
    const copy = new File(directory, name);
    if (copy.exists) copy.delete();
    await new File(uri).copy(copy);
    return copy;
  }
  if (!isWholeHere(file) && driveCopyOf(file.id)) return copyFromDrive(uri, file, new File(directory, name));
  return File.downloadFileAsync(uri, new File(directory, name), { headers, idempotent: true });
}

/** Google Drive's files come through this app's own provider, which can't be downloaded from, only read. */
async function copyFromDrive(uri: string, file: OfflineIndexFile, target: File): Promise<File> {
  if (target.exists) target.delete();
  try {
    // `c=1` keeps it out of the cache of opened Drive files.
    await new File(`${uri}&c=1`).copy(target);
  } catch (error) {
    console.warn(`Couldn't read ${file.filename} from Google Drive.`, error);
    if (target.exists) target.delete();
    throw new Error("Google Drive couldn't be read. Check this phone's internet connection.");
  }
  const copy = new File(target.uri);
  if (copy.size !== file.size) {
    copy.delete();
    throw new Error("Google Drive didn't send the whole file. Try again.");
  }
  return copy;
}

/** Android 10 and later let an app add to the gallery without asking; older ones need the storage permission. */
async function mayAddToGallery(): Promise<boolean> {
  if (Platform.OS !== "android" || Number(Platform.Version) >= 29) return true;
  const { requestPermissionsAsync } = await import("expo-media-library");
  return (await requestPermissionsAsync(true)).granted;
}

export async function saveToGallery(
  session: Session,
  files: readonly OfflineIndexFile[],
  onProgress: (done: number) => void,
): Promise<{ saved: number; problem: string | null }> {
  if (!(await mayAddToGallery())) return { saved: 0, problem: "Saving needs the storage permission. Allow it in your phone's settings." };
  const { Asset } = await import("expo-media-library");
  clearExports();
  let saved = 0;
  let failures = 0;
  let reason = "";
  for (const [slot, file] of files.entries()) {
    onProgress(saved);
    try {
      const local = await fetchOriginal(session, file, slot);
      try {
        await Asset.create(local.uri);
        saved += 1;
      } finally {
        if (local.exists) local.delete();
      }
      failures = 0;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
      console.warn("Couldn't save a file.", error);
      // Three in a row means the PC, Google Drive or the phone has a problem the rest would hit too.
      if (++failures >= 3) break;
    }
  }
  const left = files.length - saved;
  if (left === 0) return { saved, problem: null };
  return { saved, problem: `${left} ${left === 1 ? "file wasn't" : "files weren't"} saved. ${reason.split("\n")[0]!.slice(0, 120)}` };
}

/**
 * Saves the PC's smoothed copy of a video to the phone's gallery under `name` (from downloadName, as the PC's own
 * download is named). Null when it is saved, or why it can't be.
 */
export async function saveSmoothedToGallery(session: Session, name: string, id: string): Promise<string | null> {
  if (!(await mayAddToGallery())) return "Saving needs the storage permission. Allow it in your phone's settings.";
  const [{ Asset }, { exportCopy }] = await Promise.all([import("expo-media-library"), import("../../modules/smooth-motion")]);
  clearExports();
  const directory = new Directory(exportRoot(), "0");
  directory.create({ intermediates: true, idempotent: true });
  const local = new File(directory, name);
  try {
    // One cached whole is already here, so nothing is fetched again and no PC is needed.
    if (!(await exportCopy(id, local.uri))) {
      const { uri, headers } = smoothFileSource(session, id);
      await File.downloadFileAsync(uri, local, { headers, idempotent: true });
    }
    await Asset.create(local.uri);
  } finally {
    if (local.exists) local.delete();
  }
  return null;
}

export async function shareFile(session: Session, file: OfflineIndexFile): Promise<void> {
  const Sharing = await import("expo-sharing");
  clearExports();
  const local = await fetchOriginal(session, file, 0);
  // The file stays: the app it is shared to may read it after this returns.
  await Sharing.shareAsync(local.uri);
}
