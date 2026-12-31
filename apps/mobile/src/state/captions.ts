/** Keeps the captions of every post on the phone, and tells the PC what this phone's own downloads noted down (ADR-59). */
import { CAPTION_NOTES } from "@grabberx/shared/lib/caption-step";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { fetchCaptions, fetchCaptionStamps, sendCaptions } from "../core/api";
import type { Session } from "../core/api";
import { addCaption, captionFolder, captionOf, namesOnPhone, notesOf, parseBook, rowsOf, searchCaptions } from "../core/captions";
import type { CaptionBook } from "../core/captions";
import type { Listing } from "../core/listing";
import type { FoundPosts } from "../core/post-search";
import { phoneNow } from "./phone";
import { captionFile, captionNoteFiles, captionStampsFile, deleteCaptionFile, readFileNow, writeFileSoon } from "./storage";

/** Whose words: the PC's copy, or this phone's downloads until the PC has them. */
type Whose = "pc" | "own";

const books = new Map<string, CaptionBook>();
/** Goes up at unpairing, so what was under way for that PC writes nothing. */
let pairing = 0;
/** One thing at a time: two would write over each other. */
let line: Promise<unknown> = Promise.resolve();

function inLine<T>(job: () => Promise<T>): Promise<T> {
  const next = line.catch(() => {}).then(job);
  line = next;
  return next;
}

function bookOf(whose: Whose, folder: string): CaptionBook {
  const name = `${whose}-${captionFolder(folder)}`;
  let book = books.get(name);
  if (!book) books.set(name, (book = parseBook(readFileNow(captionFile(name)))));
  return book;
}

async function setBook(whose: Whose, folder: string, book: CaptionBook): Promise<void> {
  const name = `${whose}-${captionFolder(folder)}`;
  books.set(name, book);
  if (book.size === 0) deleteCaptionFile(name);
  else await writeFileSoon(captionFile(name), JSON.stringify(rowsOf(book)));
}

/** Everything known of an account. What this phone noted down itself comes on top. */
function both(folder: string): CaptionBook {
  const own = bookOf("own", folder);
  if (own.size === 0) return bookOf("pc", folder);
  const book = new Map(bookOf("pc", folder));
  for (const [post, said] of own) addCaption(book, post, said);
  return book;
}

const GOING_ON = new Set(["queued", "running", "stopping"]);

/** Takes in what downloads noted down, once they are over. */
async function takeNotes(): Promise<void> {
  const { state, files } = phoneNow();
  if (!state?.captions) return;
  const nameOf = namesOnPhone(files);
  const busy = new Set(state.jobs.filter((job) => GOING_ON.has(job.status)).map((job) => job.id));
  const started = pairing;
  for (const file of captionNoteFiles(state.captions)) {
    if (busy.has(file.name.slice(0, -CAPTION_NOTES.length))) continue;
    try {
      for (const [folder, notes] of notesOf(await file.text(), nameOf)) {
        if (started !== pairing) return;
        const book = new Map(bookOf("own", folder));
        for (const [post, said] of notes) addCaption(book, post, said);
        await setBook("own", folder, book);
      }
      file.delete();
    } catch (error) {
      console.warn("Couldn't read what a download noted down of its posts.", error);
    }
  }
}

const readStamps = (): Record<string, string> => {
  try {
    const value: unknown = JSON.parse(readFileNow(captionStampsFile()) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
};

/** The accounts with something the PC hasn't been told of. */
const untold = () => captionNoteFiles(null).map(({ name }) => /^own-(.+)\.json$/.exec(name)?.[1]).filter((folder) => folder !== undefined);

const SYNC_EVERY_MS = 5 * 60_000;
let syncedAt = 0;
/** Accounts the PC doesn't have yet, as their files are still to come, and when it said so. */
const refusedAt = new Map<string, number>();
const AGAIN_MS = 60_000;

/** With the PC there: tells it what this phone noted down, and reads what changed there. A PC too old for it changes nothing here. */
export function syncCaptions(session: Session, mayTell: boolean): Promise<void> {
  return inLine(async () => {
    const started = pairing;
    await takeNotes();
    const own = (mayTell ? untold() : []).filter((folder) => Date.now() - (refusedAt.get(folder) ?? 0) >= AGAIN_MS);
    for (const folder of own) {
      const book = bookOf("own", folder);
      // The account's own spelling, as the PC's folder has it.
      const spelled = phoneNow().files.find((file) => captionFolder(file.folder) === folder)?.folder ?? folder;
      const took = await sendCaptions(session, spelled, rowsOf(book));
      if (started !== pairing) return;
      if (!took) {
        refusedAt.set(folder, Date.now());
        continue;
      }
      refusedAt.delete(folder);
      const told = new Map(bookOf("pc", folder));
      for (const [post, said] of book) addCaption(told, post, said);
      await setBook("pc", folder, told);
      await setBook("own", folder, new Map());
    }
    if (Date.now() - syncedAt < SYNC_EVERY_MS) return;
    const answer = await fetchCaptionStamps(session);
    if (!answer || started !== pairing) return;
    const kept = readStamps();
    const next: Record<string, string> = {};
    for (const [folder, stamp] of answer.accounts) {
      if (kept[folder] !== stamp) {
        const book = await fetchCaptions(session, folder);
        if (started !== pairing) return;
        if (!book) continue;
        await setBook("pc", folder, book);
      }
      next[folder] = stamp;
      // Each as soon as it is here, so a long first read goes on where it was cut off.
      if (kept[folder] !== stamp) await writeFileSoon(captionStampsFile(), JSON.stringify({ ...kept, ...next }));
    }
    for (const folder of Object.keys(kept)) if (!(folder in next) && !answer.accounts.some(([name]) => name === folder)) await setBook("pc", folder, new Map());
    if (JSON.stringify(next) !== JSON.stringify(kept)) await writeFileSoon(captionStampsFile(), JSON.stringify(next));
    // Still reading captions for the first time: there is more to come soon.
    syncedAt = answer.reading ? 0 : Date.now();
  }).catch((error: unknown) => console.warn("Couldn't bring the captions up to date.", error));
}

/** What this phone knows of the file's post, or null. */
export async function keptCaption(file: Pick<OfflineIndexFile, "account" | "folder" | "filename">, listing: Listing | null): Promise<PostMetadata | null> {
  await inLine(takeNotes).catch(() => {});
  const { account } = file;
  return captionOf(both(account), file, listing?.accounts.find(({ folder }) => folder === account)?.site);
}

/** Posts by the words in their caption, by what this phone knows. */
export async function searchKeptCaptions(listing: Listing, raw: string): Promise<FoundPosts> {
  await inLine(takeNotes).catch(() => {});
  return searchCaptions(listing, raw, both);
}

/** A renamed album takes what the PC hasn't been told of along. The PC's own copy is read again under the new name. */
export function captionsRenamed(from: string, to: string): void {
  void inLine(async () => {
    for (const whose of ["pc", "own"] as const) {
      const moved = bookOf(whose, from);
      if (moved.size === 0 || captionFolder(from) === captionFolder(to)) continue;
      const book = new Map(bookOf(whose, to));
      for (const [post, said] of moved) addCaption(book, post, said);
      await setBook(whose, to, book);
      await setBook(whose, from, new Map());
    }
  }).catch((error: unknown) => console.warn("Couldn't move an album's captions.", error));
}

/** For unpairing; the files go with the rest of the pairing's. */
export function forgetCaptions(): void {
  pairing += 1;
  syncedAt = 0;
  refusedAt.clear();
  books.clear();
}
