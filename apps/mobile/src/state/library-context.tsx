import Constants from "expo-constants";
import { Image } from "expo-image";
import { useIsFocused } from "expo-router";
import { createContext, startTransition, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AppState } from "react-native";
import { DEVICE_PERMISSION_ORDER, NO_PHONE_ACCESS } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAccess } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import { viewed } from "@grabberx/shared/lib/view-score";
import { movedToSingles } from "../core/singles";
import {
  ApiError,
  fetchAccess,
  fetchListing,
  logout,
  pair,
  parsePairingLink,
  probeKeptCopy,
  probeMedia,
  reachPc,
  reportOpened,
  saveFavorites,
} from "../core/api";
import type { Session } from "../core/api";
import { albumCards, keepListedAlbums, renamedEntry, seenAlbum, seenAlbums } from "../core/library";
import type { AlbumTransition, Columns, HomeColumns, LibrarySort, PinchMode, SeenAlbum } from "../core/library";
import { canAskDrive, isAppOffline } from "../core/connectivity";
import type { AwayUpdates } from "../core/away-schedule";
import type { UpdateWith } from "../core/update-with";
import { START_EXTRA_MS, within } from "../core/start";
import { driveCopyOf, mergeDriveFiles, readsDrive } from "../core/drive-files";
import { favoritesOf } from "../core/favorites";
import { keepAccount, keepPlan, keptBy, noteOpened, openedAfterStop, PendingSplits, pinFiles, renamedKeep, renamedFileId, splitKeep } from "../core/keep";
import type { AlbumSplit, KeepAccount, KeepPrefs, KeepQuality, KeptBy } from "../core/keep";
import { KeepEngine } from "../core/keep-engine";
import type { KeepSource } from "../core/keep-engine";
import { withDuration, withFavorites, withoutFiles } from "../core/listing";
import { fileKey } from "../core/file-key";
import type { Listing } from "../core/listing";
import { dropFavorites, groupFavorites, NO_PENDING, queueFavorites, sendFavorites, withoutEntries, withPendingFavorites } from "../core/pending-favorites";
import type { PendingFavorites } from "../core/pending-favorites";
import type { HistoryFilter } from "../core/runs";
import { isOtherPc } from "../core/same-pc";
import { saveAllThumbs, STOPPED_THUMBS, ThumbEngine } from "../core/thumb-engine";
import { driveAuthority, drivePublicKey, driveViewerAvailable } from "../../modules/drive-viewer";
import { dropConnections, setTrustedPcs } from "../../modules/system";
import { bootDrive, ensureDriveGrant, forgetDrive, listDrive, noteAway, syncDriveAccess, useDrive } from "./drive";
import { onlineNow, useOnline } from "./network";
import { clearExports } from "./storage";
import { mergePhoneFiles, phoneCopyOf } from "../core/phone-files";
import { captionsRenamed, forgetCaptions, syncCaptions } from "./captions";
import { downloadedPosts } from "../core/new-posts";
import { downloadedHere, forgetNewPosts, newPostsAway, newPostsRenamed, seeAlbum, syncNewPosts } from "./new-posts";
import { forgetAnswers } from "./kept-answers";
import { answerRemovals } from "./removals";
import { deleteOwnFiles, forgetOutbox, outboxRenamed, sendOutbox, useOutboxFiles } from "./outbox";
import { filesStamp } from "@grabberx/shared/lib/queued-changes";
import type { QueuedChange, QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { withQueue } from "../core/pc-queue";
import type { QueueEntry } from "../core/pc-queue";
import { readSchedule } from "./away-schedule";
import { forgetLooks, syncFinds } from "./looks";
import { forgetQueue, queueChange, sendQueue, useQueue, useQueueTooOld } from "./pc-queue";
import { followRename, followSplit, hasUnsent, phoneNow, startPhoneFiles, startPhoneRest, usePhone, wakePhone } from "./phone";
import { keepStore, preloadStoreFolders, prefsUnreadable, resetPrefs, sessionUnreadable, thumbStore, wipeKeptFiles, wipeOldCopies, wipeThumbs } from "./storage";
import type { PreloadedStores } from "./storage";
import { setKeepEngine } from "./keep";
import { maySave, runEngines, savingBlockedBy, setAppInFront, setLibraryRefresh, setPcTransfers, setSaving, takeOver } from "./saving";
import { pcSourceOf } from "./saving-job";
import { setPhoneCopyContext } from "./phone-copies";
import {
  DEFAULT_PREFS,
  forgetEverything,
  loadListing,
  loadPendingFavorites,
  loadPrefs,
  loadSession,
  saveListing,
  savePendingFavorites,
  savePrefs,
  saveSession,
} from "./storage";
import type { Prefs } from "./storage";

/** How often a PC that went away is asked for: soon at first, as most of the time only the connection to it broke. */
const RETRY_MS = 5000;
const SOON_TRIES = 12;
const LATER_EACH = 3;
const TURNED_AWAY = "Your PC no longer knows this phone. Pair it again. What this phone keeps stays, unless you pair it with another PC.";
const NO_FAVORITES: ReadonlyMap<string, OfflineIndexFile> = new Map();
/** How often the list is read again while the app sits open, for changes made on the PC. */
const HEARTBEAT_MS = 30_000;
/** Writing the list is a stringify of megabytes on the thread that draws the app, so it waits for a quiet moment, up to this long. */
const SAVE_LISTING_WITHIN_MS = 4000;

export type Problem = { kind: "unreachable" } | { kind: "disabled" } | { kind: "error"; message: string };

interface Library {
  booting: boolean;
  session: Session | null;
  listing: Listing | null;
  problem: Problem | null;
  /** Neither the PC nor the internet can be reached, so only what is saved on this phone opens. */
  offline: boolean;
  refreshing: boolean;
  /** Goes up each time the PC answers again, so pictures that failed meanwhile are asked for once more. */
  connection: number;
  /** Why the pairing screen is showing, when the phone didn't ask to be unpaired. */
  unpairedReason: string | null;
  prefs: Prefs;
  /** What the PC lets this phone do. All off while it can't be reached. */
  access: PhoneAccess;
  /** What the PC let this phone do the last time it answered, for while it is away; null when it never has. */
  lastAccess: Pick<PhoneAccess, "canFavorite"> | null;
  /** Saves thumbnails on this phone; null until it is paired. */
  thumbs: ThumbEngine | null;
  /** Saves every thumbnail now, whatever saving usually waits for. The first time also keeps them up to date from then on. */
  saveThumbs: () => void;
  stopThumbs: () => void;
  /** Whether thumbnails of new files are saved by themselves. */
  setKeepUpThumbs: (on: boolean) => void;
  /** Deletes every saved thumbnail and stops saving them. */
  clearThumbs: () => Promise<void>;
  /** Whether saving waits while Android's Battery Saver is on. */
  setPauseOnBatterySaver: (on: boolean) => void;
  setGroupPosts: (on: boolean) => void;
  setPhoneBadge: (on: boolean) => void;
  setUpdateWith: (choice: UpdateWith) => void;
  setAwayUpdates: (choice: AwayUpdates) => void;
  /** Keeps whole files on this phone by itself; null until the phone is paired. */
  keep: KeepEngine | null;
  /** Changes what this phone keeps whole. */
  setKeep: (change: (current: KeepPrefs) => KeepPrefs) => void;
  /** What keeps a file whole here without it being kept by hand: its star, or its whole account. Null when nothing does. */
  keptBy: (file: OfflineIndexFile) => KeptBy | null;
  /** Keeps these files on this phone by hand, as originals unless a quality is given, or lets them go. */
  pinFiles: (files: readonly OfflineIndexFile[], on: boolean, quality?: KeepQuality) => void;
  /** Keeps an account whole on this phone, or lets it go. */
  keepAccount: (folder: string, rule: KeepAccount | null) => void;
  /** A file was opened in the viewer, which may keep it. */
  keepOpened: (file: OfflineIndexFile) => void;
  /**
   * Deletes every file kept here on purpose (by hand, favorites, accounts). What is still chosen is saved again, unless
   * `stop` also takes those choices back. Files kept because they were opened are a cache of their own and stay.
   */
  clearKept: (stop?: boolean) => void;
  /** Deletes the files kept only because they were opened, and forgets that they were. Every other kept file stays. */
  clearOpened: () => void;
  /** Reads the saved list from the PC again, whole. Rejects when the PC can't give it, and then nothing changed. */
  renewListing: () => Promise<void>;
  /** The app's own settings back at their defaults; see `resetPrefs`. */
  resetSettings: () => void;
  /** Deletes this phone's access to Google Drive, or asks the PC for it again. */
  setDriveOff: (off: boolean) => Promise<void>;
  /** Favorites changed here that the PC hasn't been told of. */
  waitingFavorites: number;
  /** What saving waits for, and whether it goes on without the app. */
  setSaveOptions: (change: Partial<Pick<Prefs, "onlyWhenCharging" | "onlyUnmetered" | "saveInBackground">>) => void;
  /** Rejects with the PC's reason when it refused the change. While the PC is out of reach the change waits on this phone. */
  setFavorite: (account: string, keys: readonly string[], on: boolean) => Promise<void>;
  /** Takes files that were deleted on the PC off the phone. */
  removeFiles: (files: readonly OfflineIndexFile[]) => void;
  /** Whether the PC has the file, by what it told last. */
  isOnPc: (id: string) => boolean;
  /** Deletes files of the PC's as soon as it is back; they leave the phone's screens now. Answers how to take it back. */
  deleteFilesLater: (files: readonly OfflineIndexFile[]) => () => void;
  /** The same for a whole folder. */
  deleteFolderLater: (folder: string) => () => void;
  pairWith: (link: string) => Promise<void>;
  /**
   * Pairs a phone from before HTTPS again with the same PC (ADR-18), keeping everything it has saved, and signs the old
   * session out on the PC.
   */
  pairAgain: (link: string) => Promise<void>;
  unpair: () => Promise<void>;
  refresh: () => Promise<void>;
  setSort: (sort: LibrarySort) => void;
  setView: (view: Prefs["view"]) => void;
  /** Notes the album as opened now, and what is in it as seen. */
  markOpened: (folder: string) => void;
  /** Notes what is in the album now as seen (on the way out, for files that came in while it was open). */
  markSeen: (folder: string) => void;
  /** An album was renamed on the PC: what was seen and opened in it moves with it. */
  albumRenamed: (from: string, to: string) => void;
  /** An album was split by site on the PC, into `folders` besides itself: what is kept here of the files goes with them. */
  albumSplit: (from: string, folders: readonly string[]) => Promise<void>;
  setColumns: (columns: Columns) => void;
  setHomeColumns: (columns: HomeColumns) => void;
  setPinchMode: (mode: PinchMode) => void;
  setAlbumTransition: (transition: AlbumTransition) => void;
  setHistoryFilter: (filter: HistoryFilter) => void;
  setVideoPrefs: (change: Partial<Pick<Prefs, "videoAutoplay" | "videoMuted">>) => void;
  /** Records a video's duration learned during playback when the listing did not carry one. */
  noteVideoDuration: (file: Pick<OfflineIndexFile, "id" | "v" | "duration">, seconds: number) => void;
  /** Reads the list again after something was changed on the PC. */
  changed: () => Promise<void>;
}

const LibraryContext = createContext<Library | null>(null);

/** What a thumbnail needs. Apart from the rest, so a grid doesn't redraw every tile when anything else changes. */
interface Media {
  session: Session | null;
  connection: number;
  thumbs: ThumbEngine | null;
  away: boolean;
}

const MediaContext = createContext<Media | null>(null);

export function useMedia(): Media {
  const value = use(MediaContext);
  if (!value) throw new Error("useMedia needs LibraryProvider above it.");
  return value;
}

export function useLibrary(): Library {
  const value = use(LibraryContext);
  if (!value) throw new Error("useLibrary needs LibraryProvider above it.");
  return value;
}

/**
 * Goes round a screen that stays mounted while another is in front. Out of sight it keeps the library it last showed:
 * every star, opened file and new list redrew each hidden screen and its grid, in the middle of what the screen in
 * front was doing. It catches up when it is in front again, and before that once nothing has changed for `after` ms,
 * a little at a time, so going back to it finds it as it should be.
 */
export function HeldLibrary({ after, children }: { after: number; children: ReactNode }) {
  const live = useLibrary();
  const focused = useIsFocused();
  const [held, setHeld] = useState(live);
  // As React asks for keeping the last of something: at once, before the screen itself is drawn.
  if (focused && held !== live) setHeld(live);
  useEffect(() => {
    if (focused || held === live) return;
    const timer = setTimeout(() => startTransition(() => setHeld(live)), after);
    return () => clearTimeout(timer);
  }, [focused, held, live, after]);
  return <LibraryContext value={focused ? live : held}>{children}</LibraryContext>;
}

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  /** Favorites changed here that the PC hasn't been told of. */
  const [pendingFavorites, setPendingFavorites] = useState<PendingFavorites>(NO_PENDING);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [connection, setConnection] = useState(0);
  /** The PC has answered since the app started. Until then nothing says whether it is there. */
  const [connectedOnce, setConnectedOnce] = useState(false);
  const [unpairedReason, setUnpairedReason] = useState<string | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(DEFAULT_PREFS);
  /** What `prefs` is about to be. Changes build on this one: they come while the app isn't drawn, too. */
  const prefsRef = useRef<Prefs>(DEFAULT_PREFS);
  const setPrefs = useCallback((next: Prefs) => {
    prefsRef.current = next;
    setPrefsState(next);
    setSaving({ prefs: next });
  }, []);
  const [access, setAccess] = useState<PhoneAccess>(NO_PHONE_ACCESS);
  const [thumbs, setThumbs] = useState<ThumbEngine | null>(null);
  const [keep, setKeepState] = useState<KeepEngine | null>(null);
  /** Durations learned from playback for files whose PC/Drive listing did not carry one yet. */
  const [learnedDurations, setLearnedDurations] = useState<Record<string, number>>({});
  const { mayFavorite } = prefs;
  const lastAccess = useMemo(() => (mayFavorite === null ? null : { canFavorite: mayFavorite }), [mayFavorite]);
  const phone = usePhone();
  /** Those it downloaded, and those that wait here to be added to the PC. */
  const outbox = useOutboxFiles();
  const ownFiles = useMemo(() => (outbox.length > 0 ? [...phone.files, ...outbox] : phone.files), [phone.files, outbox]);
  const drive = useDrive();
  const online = useOnline();
  const reach = { online, unreachable: problem?.kind === "unreachable", driveProblem: drive.problem };
  const offline = isAppOffline(reach);
  /** The phone goes by itself while the PC can't be reached, and at the start when it couldn't be last time. */
  const away = readsDrive({ unreachable: reach.unreachable, answered: connectedOnce, failed: problem !== null, lastAway: drive.lastAway });
  /** Google Drive is gone to then, unless there is no internet to reach it over. */
  const onDrive = away && canAskDrive(reach);
  /** What Google Drive adds, which is only looked at then. */
  const driveFiles = away && drive.held ? drive.files : null;
  /** The PC's list with what this phone downloaded itself, and what only Drive has. */
  const merged = useMemo(() => {
    const base = mergeDriveFiles(mergePhoneFiles(listing, ownFiles), driveFiles, driveAuthority, onDrive);
    if (!base || Object.keys(learnedDurations).length === 0) return base;
    let patched: OfflineIndexFile[] | null = null;
    for (let i = 0; i < base.files.length; i++) {
      const file = base.files[i]!;
      if (file.duration !== undefined) continue;
      const learned = learnedDurations[`${file.id}|${file.v}`];
      if (learned === undefined) continue;
      patched ??= base.files.slice();
      patched[i] = { ...file, duration: learned };
    }
    return patched ? { ...base, files: patched } : base;
  }, [listing, ownFiles, driveFiles, onDrive, learnedDurations]);
  /** The same with the favorites still to be sent, and without what waits to be deleted on the PC: what every screen shows. */
  const queue = useQueue();
  const shown = useMemo(() => withQueue(withPendingFavorites(merged, pendingFavorites), queue), [merged, pendingFavorites, queue]);
  // Once the downloads are read: an empty list from before that would say that nothing waits.
  const downloads = phone.state && merged ? phone.files : null;
  useEffect(() => {
    if (!downloads) return;
    const sites = new Map(shownRef.current?.accounts.map(({ folder, site }) => [folder, site]));
    const siteOf = (folder: string) => sites.get(folder);
    downloadedHere(downloadedPosts(downloads, siteOf, false), downloadedPosts(downloads, siteOf, true));
  }, [downloads]);
  const driveReady = driveFiles !== null && onDrive;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  // The refresh in flight reads these, and must notice that the phone was unpaired while it waited.
  const sessionRef = useRef<Session | null>(null);
  const listingRef = useRef<Listing | null>(null);
  const pendingRef = useRef<PendingFavorites>(NO_PENDING);
  /** Waiting favorites being sent, which a newer change must not overtake. */
  const sendingFavorites = useRef<Promise<void> | null>(null);
  /** The newest list the PC sent: only such a list can say an album is gone, not one kept on the phone. */
  const fetchedListing = useRef<Listing | null>(null);
  /** What was seen in albums let go of since the app started, by folder. */
  const letGo = useRef<Record<string, SeenAlbum>>({});
  /** Albums the PC split, whose kept files still have to move. */
  const splits = useRef(new PendingSplits());
  const inFlight = useRef<{ session: Session; job: Promise<void> } | null>(null);
  const wasUnreachable = useRef(false);
  /** The PC answered the last time it was asked. */
  const answering = useRef(false);
  const problemRef = useRef<Problem | null>(null);
  problemRef.current = problem;
  const thumbsRef = useRef<ThumbEngine | null>(null);
  const driveOff = useRef(DEFAULT_PREFS.driveOff);
  const keepRef = useRef<KeepEngine | null>(null);
  /** Whether Google Drive is what the phone reads, for where a kept file comes from. */
  const awayRef = useRef(false);

  /**
   * The PC's original while it can be reached, else Google Drive's copy, else nothing for now. Only the PC makes smaller
   * ones. Reads only refs, so the engine can ask it whenever it looks, from any render.
   */
  const keepSourceOf = (current: Session, file: OfflineIndexFile, quality: OfflineQuality): KeepSource => {
    if (!awayRef.current) return pcSourceOf(current, file, quality);
    if (quality !== "original") return null;
    const drive = driveCopyOf(file.id);
    // `c=1` keeps the copy out of the cache of opened Drive files: the kept file has its own place.
    return drive ? { kind: "content", uri: `${drive.uri}&c=1` } : null;
  };
  /** Unpairing still deleting what was saved, which a new pairing must not start under. */
  const forgetting = useRef(Promise.resolve());
  /**
   * The pairing the PC turned away (a 401), whose files are still on the phone. Pairing again keeps
   * them: the PC may only have lost its list of phones for a while, or have a new address. With a PC known to be another
   * one (`isOtherPc`), they go.
   */
  const parked = useRef<Session | null>(null);
  /** What the keep effect last went by, to tell a file let go of on purpose from one missing from a list. */
  const lastKeepPlan = useRef<{ keep: KeepPrefs; favorites: ReadonlyMap<string, OfflineIndexFile> } | null>(null);
  /** The newest list still to be written, and the idle callback that will write it. */
  const unsaved = useRef<{ listing: Listing; idle: number | null } | null>(null);

  const flushListing = useCallback(() => {
    const waiting = unsaved.current;
    unsaved.current = null;
    if (!waiting) return;
    if (waiting.idle !== null) cancelIdleCallback(waiting.idle);
    void saveListing(waiting.listing).catch((error) => console.warn("Couldn't keep the listing.", error));
  }, []);

  /** Several changes in a row are written once, with the last of them. */
  const keepListing = useCallback(
    (next: Listing) => {
      const waiting = unsaved.current;
      if (waiting) {
        waiting.listing = next;
        return;
      }
      const entry: { listing: Listing; idle: number | null } = { listing: next, idle: null };
      entry.idle = requestIdleCallback(flushListing, { timeout: SAVE_LISTING_WITHIN_MS });
      unsaved.current = entry;
    },
    [flushListing],
  );

  const changePending = useCallback((next: PendingFavorites) => {
    if (next === pendingRef.current) return;
    pendingRef.current = next;
    setPendingFavorites(next);
    savePendingFavorites(next);
  }, []);

  /** Stops the engines and shows the pairing screen. `wipe` also deletes everything saved, as unpairing does. */
  const leave = useCallback(
    (reason: string | null, wipe: boolean): Promise<void> => {
      const waiting = unsaved.current;
      unsaved.current = null;
      if (waiting?.idle != null) cancelIdleCallback(waiting.idle);
      // Kept for the next pairing, a write still waiting is done now; for unpairing it would put the list back.
      if (waiting && !wipe) void saveListing(waiting.listing).catch((error) => console.warn("Couldn't keep the listing.", error));
      const engine = thumbsRef.current;
      const kept = keepRef.current;
      thumbsRef.current = null;
      keepRef.current = null;
      lastKeepPlan.current = null;
      setKeepEngine(null);
      setThumbs(null);
      setKeepState(null);
      setSaving({ paired: false });
      setAccess(NO_PHONE_ACCESS);
      parked.current = wipe ? null : sessionRef.current;
      sessionRef.current = null;
      setTrustedPcs([]);
      listingRef.current = null;
      pendingRef.current = NO_PENDING;
      setPendingFavorites(NO_PENDING);
      fetchedListing.current = null;
      splits.current.clear();
      letGo.current = {};
      setSession(null);
      setListing(null);
      setLearnedDurations({});
      setProblem(null);
      if (wipe) {
        setPrefs(DEFAULT_PREFS);
        driveOff.current = false;
      }
      setUnpairedReason(reason);
      forgetting.current = forgetting.current.then(async () => {
        // Stopped first, so nothing is written after it has been deleted.
        await Promise.all([engine?.stop(), kept?.stop()]);
        if (wipe) await wipeEverything();
      });
      return forgetting.current;
    },
    [setPrefs],
  );

  const forget = useCallback((reason: string | null) => leave(reason, true), [leave]);
  /** The PC turned this phone away. Nothing is deleted: a PC that lost its list of phones would otherwise cost every kept file. */
  const turnedAway = useCallback(() => leave(TURNED_AWAY, false), [leave]);

  const changeListing = useCallback((change: (current: Listing) => Listing) => {
    if (!listingRef.current) return;
    const next = change(listingRef.current);
    listingRef.current = next;
    setListing(next);
    keepListing(next);
  }, [keepListing]);

  /** Tells the PC, which just answered, of the favorites changed while it was away. True when it took any. */
  const sendPending = useCallback(
    async (current: Session): Promise<boolean> => {
      if (sendingFavorites.current || pendingRef.current.length === 0) return false;
      let took = false;
      const job = (async () => {
        const { saved, refused } = await sendFavorites(pendingRef.current, (account, keys, on, onSaved) =>
          saveFavorites(current, account, keys, on, undefined, onSaved),
        );
        if (sessionRef.current !== current) return;
        // Into the list in the same moment they stop waiting, so no star blinks. One changed again since still waits.
        const still = new Set(pendingRef.current);
        for (const { account, on, entries } of groupFavorites(saved.filter((entry) => still.has(entry)))) {
          changeListing((listing) => withFavorites(listing, account, entries.map(({ key }) => key), on));
        }
        changePending(withoutEntries(pendingRef.current, [...saved, ...refused]));
        // A refused star stops showing; the list read after it shows what the PC has.
        took = saved.length > 0 || refused.length > 0;
      })();
      sendingFavorites.current = job;
      try {
        await job;
      } finally {
        sendingFavorites.current = null;
      }
      return took;
    },
    [changeListing, changePending],
  );

  const changePrefs = useCallback(
    (change: (current: Prefs) => Prefs) => {
      const next = change(prefsRef.current);
      if (next === prefsRef.current) return;
      setPrefs(next);
      void savePrefs(next).catch(() => {});
    },
    [setPrefs],
  );

  /**
   * Moves what is kept of a split album's files to their new names. Before the list with those names is shown: a file that
   * is only missing from the list for a moment would otherwise be fetched again.
   */
  const followSplits = useCallback(
    (next: Listing, asked: readonly AlbumSplit[]) => {
      for (const { split, moves } of splits.current.arrived(next.files, asked)) {
        const { from, folders } = split;
        keepRef.current?.rekey(moves.map(({ file, oldId }) => [fileKey({ id: oldId, v: file.v }), fileKey(file)] as const));
        const moved = new Map(moves.map(({ file, oldId }) => [oldId, file.id]));
        changePrefs((saved) => folders.reduce((prefs, folder) => withSeen(prefs, next, folder), { ...saved, keep: splitKeep(saved.keep, from, moved, folders) }));
        followSplit(from, moves.map(({ file }) => file));
      }
      for (const [from, files] of movedToSingles(phoneNow().files, next.files)) followSplit(from, files);
    },
    [changePrefs],
  );

  /** The PC did a change that waited here: the phone does its own part of it. Set below, where what it needs is. */
  const doneWaiting = useRef<(entry: QueueEntry, outcome: QueuedOutcome) => void>(() => {});

  const refresh = useCallback((): Promise<void> => {
    const current = sessionRef.current;
    if (!current) return Promise.resolve();
    // One at a time, but a request still waiting on an earlier pairing doesn't count.
    if (inFlight.current?.session === current) return inFlight.current.job;
    // Said only where it is shown, on an empty library or a problem's notice. Otherwise every screen in the app drew
    // itself twice for each background read, one that found nothing new included.
    if (!listingRef.current || problemRef.current) setRefreshing(true);
    const job = (async () => {
      try {
        const base = listingRef.current;
        const asked = splits.current.asking();
        // Asked together, answered in the old order: a refused or unreachable access wins over whatever the list did.
        const stop = new AbortController();
        const listingJob = fetchListing(current, base, fetch, stop.signal);
        // Not waited for yet, it must not end up an unhandled rejection.
        listingJob.catch(() => {});
        // The list waits on the same connection, which is only let go of once nothing does.
        const renew = () => {
          stop.abort();
          return dropConnections();
        };
        const allowed = await reachPc(current, renew, answering.current);
        answering.current = true;
        if (sessionRef.current !== current) return;
        setAccess((previous) => (JSON.stringify(previous) === JSON.stringify(allowed) ? previous : allowed));
        if (allowed.limits) setPcTransfers(allowed.limits.transfers);
        const mayFavorite = allowed.canFavorite;
        const mayDo = DEVICE_PERMISSION_ORDER.filter((permission) => allowed[permission]);
        changePrefs((saved) => (saved.mayFavorite === mayFavorite && String(saved.mayDo) === String(mayDo) ? saved : { ...saved, mayFavorite, mayDo }));
        void syncDriveAccess(current, allowed.canUseDrive && !driveOff.current);
        if (allowed.canDownload) void answerRemovals(current);
        void syncNewPosts(current, allowed.canFavorite);
        void syncCaptions(current, allowed.canDownload);
        void syncFinds(current);
        void readSchedule(current, () => sessionRef.current === current);
        const result = await (stop.signal.aborted ? fetchListing(current, base) : listingJob);
        if (sessionRef.current !== current) return;
        if (listingRef.current === base) {
          if (result.kind === "listing") followSplits(result.listing, asked);
          else if (result.kind !== "disabled" && base) followSplits(base, asked);
        }
        // A star, a delete or a video's length changed the list on the phone while this read was out: the PC's answer may
        // predate it and would undo it on screen. It is let go of and asked for again, or what is new on the PC would
        // stay unseen until something else reads the list.
        const overtaken = result.kind === "listing" && listingRef.current !== base;
        if (result.kind === "listing" && !overtaken) {
          fetchedListing.current = result.listing;
          listingRef.current = result.listing;
          setListing(result.listing);
          keepListing(result.listing);
        }
        setProblem(result.kind === "disabled" ? { kind: "disabled" } : null);
        setConnectedOnce(true);
        noteAway(false);
        if (wasUnreachable.current) {
          wasUnreachable.current = false;
          setConnection((value) => value + 1);
          thumbsRef.current?.nudge();
          keepRef.current?.nudge();
        }
        // Not waited for: the list is already here. What was sent is read back, as after any other change.
        void sendPending(current)
          .then(async (took) => (await sendQueue(current, () => sessionRef.current === current, mayGo, (entry, outcome) => doneWaiting.current(entry, outcome))) || took)
          .then((took) => (took || overtaken ? refresh() : undefined))
          // Last, as it can take long: a folder that was renamed or deleted here is so by now.
          .then(async () => (allowed.canAddFiles && (await sendOutbox(current, () => sessionRef.current === current)) ? refresh() : undefined));
      } catch (error) {
        if (sessionRef.current !== current) return;
        if (error instanceof ApiError && error.kind === "unauthorized") {
          await turnedAway();
        } else if (error instanceof ApiError && error.kind === "unreachable") {
          wasUnreachable.current = true;
          answering.current = false;
          setAccess(NO_PHONE_ACCESS);
          newPostsAway();
          setProblem({ kind: "unreachable" });
          noteAway(true);
          if (onlineNow() !== false) void listDrive();
        } else {
          setProblem({ kind: "error", message: error instanceof Error ? error.message : "The library couldn't be read." });
        }
      } finally {
        if (inFlight.current?.session === current) inFlight.current = null;
        if (inFlight.current === null) setRefreshing(false);
      }
    })();
    inFlight.current = { session: current, job };
    return job;
  }, [turnedAway, keepListing, sendPending, changePrefs, followSplits]);

  const startEngines = useCallback(
    (current: Session, preloaded?: PreloadedStores) => {
      const engine = new ThumbEngine({
        session: current,
        store: thumbStore,
        pc: { check: fetchAccess, probe: probeMedia },
        onSavedAll: () => changePrefs((saved) => ({ ...saved, thumbs: { ...saved.thumbs, saving: false } })),
        onRevoked: () => void turnedAway(),
        // It can lose the PC before anything else asks.
        onUnreachable: () => {
          if (!wasUnreachable.current) void refresh();
        },
        blockedBy: savingBlockedBy,
      });
      try {
        engine.load(preloaded?.thumbs);
      } catch (error) {
        console.warn("Couldn't read the saved thumbnails.", error);
      }
      engine.setFiles(listingRef.current?.files ?? []);
      thumbsRef.current = engine;
      setThumbs(engine);

      // The whole files this phone keeps by itself go on with the same session.
      const kept = new KeepEngine({
        store: keepStore,
        sourceOf: (file, quality) => keepSourceOf(current, file, quality),
        probe: (uri) => probeKeptCopy(current, uri),
        blockedBy: savingBlockedBy,
      });
      try {
        kept.load(preloaded ? { names: preloaded.kept, notes: preloaded.keptNotes } : undefined);
      } catch (error) {
        console.warn("Couldn't read the files kept on this phone.", error);
      }
      keepRef.current = kept;
      setKeepEngine(kept);
      setKeepState(kept);
      runEngines({ thumbs: engine, keep: kept });
    },
    [refresh, turnedAway, changePrefs],
  );

  useEffect(() => {
    void (async () => {
      setAppInFront(AppState.currentState !== "background");
      // A job with the app closed, or the app's screens from before Android took them away, may still be saving. They are
      // told to stop at once; only their last file is waited for.
      await within(takeOver, START_EXTRA_MS, undefined, "the end of what was being saved");
      // Only what the first frame of Library needs blocks `setBooting(false)`; offline folder names run in parallel on
      // IO. Until then the app draws nothing, so what isn't needed is waited for only so long, and nothing here may
      // end it: away from the PC it reads Android's keystore and a list of megabytes, which can hang or fail.
      const [savedSession, savedListing, savedPrefs, preloaded] = await Promise.all([
        loadSession(),
        loadListing(),
        loadPrefs(),
        within(preloadStoreFolders, START_EXTRA_MS, undefined, "the names of the saved files"),
        within(startPhoneFiles, START_EXTRA_MS, undefined, "this phone's downloads"),
        within(bootDrive, START_EXTRA_MS, undefined, "Google Drive"),
      ]);
      // Saved natively too, for background jobs; said again here in case the session and that copy ever differ.
      setTrustedPcs(savedSession?.pin ? [savedSession.pin] : []);
      sessionRef.current = savedSession;
      listingRef.current = savedSession ? savedListing : null;
      setSession(savedSession);
      setListing(listingRef.current);
      if (savedSession) {
        pendingRef.current = loadPendingFavorites();
        setPendingFavorites(pendingRef.current);
      }
      // Prefs left by an unpairing that was cut short belong to the PC before, not to the next one.
      const prefsNow = savedSession || sessionUnreadable() ? savedPrefs : DEFAULT_PREFS;
      // A session that couldn't be read may still be there: Android's jobs are left as they are.
      setSaving({ paired: savedSession !== null || (sessionUnreadable() ? undefined : false), prefs: prefsNow });
      setPrefs(prefsNow);
      driveOff.current = prefsNow.driveOff;
      if (savedSession) {
        try {
          startEngines(savedSession, preloaded);
        } catch (error) {
          console.warn("Couldn't start saving files on this phone.", error);
        }
      }
      // Left over if the app was closed while unpairing: the session goes first, so the rest may still be here. A
      // session that couldn't be read says nothing of that, and wiping then would cost what was kept.
      else if (!sessionUnreadable()) forgetting.current = forgetting.current.then(() => wipeEverything());
      setBooting(false);
      void refresh();
      // Finish reading phone download state/accounts and the Drive grant off the startup critical path.
      void startPhoneRest();
      requestIdleCallback(() => wipeOldCopies());
      if (savedSession && !prefsNow.driveOff) void ensureDriveGrant();
    })().catch((error: unknown) => {
      // Not expected, but a screen that says what is wrong beats one that stays empty.
      console.warn("Couldn't finish starting.", error);
      setBooting(false);
    });
  }, [refresh, startEngines, setPrefs]);

  useEffect(() => {
    thumbs?.setFiles(listing?.files ?? []);
  }, [thumbs, listing]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setAppInFront(state === "active");
      // Android may end the app once it is out of sight, so what waits to be written is written now.
      if (state === "background") flushListing();
      if (state === "active") {
        void refresh();
        thumbsRef.current?.nudge();
        keepRef.current?.nudge();
      }
    });
    return () => subscription.remove();
  }, [refresh, flushListing]);

  // A job Android starts while the app is only out of sight reads the library with the app's own refresh.
  useEffect(() => {
    if (booting) return;
    setLibraryRefresh(refresh);
    return () => setLibraryRefresh(null);
  }, [booting, refresh]);

  const unreachable = problem?.kind === "unreachable";
  // The phone's own downloads go on when the app opens, and go to the PC once it answers.
  const queueTooOld = useQueueTooOld();
  // A folder that is about to be deleted there gets none of this phone's files first.
  const holdsFiles = !queueTooOld && queue.some(({ state, change }) => state === "waiting" && change.action === "account.delete");
  const pcThere = session !== null && connectedOnce && !unreachable && !holdsFiles;
  useEffect(() => {
    if (booting || !session) return;
    wakePhone(pcThere);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") wakePhone(pcThere);
    });
    return () => subscription.remove();
  }, [booting, session, pcThere]);
  // Videos waiting to be saved from this phone's own smoothing come from the PC only while it can be reached.
  const pcAway = offline || unreachable;
  useEffect(() => {
    if (booting) return;
    setPhoneCopyContext(session, pcAway);
  }, [booting, session, pcAway]);
  // What the phone sent is on the PC's list now.
  const syncedAt = phone.state?.sync.at ?? 0;
  const sentBefore = useRef(0);
  useEffect(() => {
    if (syncedAt > 0 && sentBefore.current > 0 && phoneNow().files.length > 0) void refresh();
    sentBefore.current = syncedAt;
  }, [syncedAt, refresh]);
  useEffect(() => {
    if (!unreachable) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (tries > SOON_TRIES && tries % LATER_EACH !== 0) return;
      if (maySave()) void refresh();
    }, RETRY_MS);
    return () => clearInterval(timer);
  }, [unreachable, refresh]);
  // The PC has no way to say that something changed there, so it is asked now and then.
  useEffect(() => {
    if (!pcThere) return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void refresh();
    }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [pcThere, refresh]);
  // The phone moved to another network, or lost it: whether the PC is there is worth asking at once.
  const onlineBefore = useRef(online);
  useEffect(() => {
    if (onlineBefore.current === online) return;
    onlineBefore.current = online;
    void refresh();
  }, [online, refresh]);

  // Drive's list is read again, if it is old, as soon as it is what the phone shows.
  useEffect(() => {
    if (onDrive && drive.held) void listDrive();
  }, [onDrive, drive.held]);

  // Pictures that found nothing before Drive's list was here are asked for once more, also as the first one fills in.
  useEffect(() => {
    if (driveReady) setConnection((value) => value + 1);
  }, [driveReady, driveFiles]);

  /**
   * Trusts the PC's pin from the code, then pairs, sending this phone's Drive key. If pairing fails, the trust goes back
   * to what the current session had.
   */
  const pairSecurely = useCallback(async (link: string): Promise<Session> => {
    const parsed = parsePairingLink(link);
    if (!parsed.ok) throw new ApiError("refused", parsed.error);
    const trustCurrent = () => setTrustedPcs(sessionRef.current?.pin ? [sessionRef.current.pin] : []);
    if (parsed.pin && !setTrustedPcs([parsed.pin])) {
      throw new ApiError("refused", "This build of grabberX can't make a secure connection to the PC. Install the latest grabberX on this phone.");
    }
    try {
      const driveKey = driveViewerAvailable ? await drivePublicKey().catch(() => null) : null;
      return await pair(link, undefined, Constants.expoConfig?.name, driveKey);
    } catch (error) {
      trustCurrent();
      throw error;
    }
  }, []);

  const pairWith = useCallback(
    async (link: string) => {
      // An unpair still deleting would otherwise remove the Drive key this phone is about to pair with.
      await forgetting.current;
      const next = await pairSecurely(link);
      const before = parked.current;
      parked.current = null;
      if (before && !isOtherPc(before, next)) {
        // What was kept, and the list, carry on.
        listingRef.current = await loadListing();
        setListing(listingRef.current);
        pendingRef.current = loadPendingFavorites();
        setPendingFavorites(pendingRef.current);
      } else if (before) {
        await wipeEverything(true);
        setPrefs(DEFAULT_PREFS);
        driveOff.current = false;
      }
      setSaving({ paired: true });
      await saveSession(next);
      sessionRef.current = next;
      setUnpairedReason(null);
      setSession(next);
      startEngines(next);
      void refresh();
    },
    [refresh, startEngines, pairSecurely, setPrefs],
  );

  const pairAgain = useCallback(
    async (link: string) => {
      const old = sessionRef.current;
      const next = await pairSecurely(link);
      await saveSession(next);
      // The engines hold the old session; they stop and start again with the new one, keeping what is saved.
      const engine = thumbsRef.current;
      const kept = keepRef.current;
      thumbsRef.current = null;
      keepRef.current = null;
      await Promise.all([engine?.stop(), kept?.stop()]);
      sessionRef.current = next;
      setUnpairedReason(null);
      setSession(next);
      startEngines(next);
      void refresh();
      // The old session goes from the PC's list of phones; a PC that doesn't answer still has it to remove by hand.
      if (old && old.token !== next.token) void logout(old).catch(() => {});
    },
    [refresh, startEngines, pairSecurely],
  );

  const unpair = useCallback(async () => {
    const current = sessionRef.current;
    // Unpairing works with the PC off; the phone can then also be removed in the PC's Settings.
    if (current) void logout(current).catch(() => {});
    await forget(null);
  }, [forget]);

  const setSort = useCallback((sort: LibrarySort) => changePrefs((current) => ({ ...current, sort })), [changePrefs]);
  const setView = useCallback((view: Prefs["view"]) => changePrefs((current) => ({ ...current, view })), [changePrefs]);
  const markOpened = useCallback(
    (folder: string) => {
      const now = Date.now();
      seeAlbum(folder);
      changePrefs((current) => ({
        ...withSeen(current, shownRef.current, folder),
        openedAt: { ...current.openedAt, [folder]: now },
        views: { ...current.views, [folder]: viewed(current.views[folder], now) },
      }));
      // Best effort: away from home the PC just doesn't hear of it.
      if (sessionRef.current) void reportOpened(sessionRef.current, folder).catch(() => {});
    },
    [changePrefs],
  );
  const markSeen = useCallback(
    (folder: string) => {
      seeAlbum(folder);
      changePrefs((current) => withSeen(current, shownRef.current, folder));
    },
    [changePrefs],
  );
  const albumRenamed = useCallback(
    (from: string, to: string) => {
      // A list read while the rename was out may have let the old name go already.
      const aside = letGo.current[from];
      delete letGo.current[from];
      // What is kept of the album's files moves to their new names now, before the list with them arrives.
      const moved = (shownRef.current?.files ?? []).flatMap((file) => {
        const id = renamedFileId(file.id, from, to);
        return id === file.id ? [] : [[fileKey(file), fileKey({ id, v: file.v })] as const];
      });
      keepRef.current?.rekey(moved);
      newPostsRenamed(from, to);
      followRename(from, to);
      outboxRenamed(from, to);
      captionsRenamed(from, to);
      changePrefs((current) => {
        const before = current.seen && (from in current.seen || !aside ? current.seen : { ...current.seen, [from]: aside });
        const openedAt = renamedEntry(current.openedAt, from, to);
        const views = renamedEntry(current.views, from, to);
        const seen = before && renamedEntry(before, from, to);
        const keep = renamedKeep(current.keep, from, to);
        return openedAt === current.openedAt && views === current.views && seen === current.seen && keep === current.keep
          ? current
          : { ...current, openedAt: { ...openedAt }, views: { ...views }, seen: seen && { ...seen }, keep };
      });
    },
    [changePrefs],
  );
  /** Reads the list again after a change. A read already under way may have started before it. */
  const refreshAfterChange = useCallback(async () => {
    await inFlight.current?.job;
    await refresh();
  }, [refresh]);

  const albumSplit = useCallback(
    async (from: string, folders: readonly string[]) => {
      if (!sessionRef.current || folders.length === 0) return;
      splits.current.add({ from, folders });
      // A read in the background may have been sooner, and its list is the one shown.
      if (listingRef.current) followSplits(listingRef.current, []);
      await refreshAfterChange();
    },
    [followSplits, refreshAfterChange],
  );
  doneWaiting.current = ({ change, own = [] }, outcome) => {
    if (outcome.state === "done" && change.action === "account.rename") albumRenamed(change.account, outcome.folder ?? change.to);
    if (outcome.state === "done" && outcome.split) void albumSplit(change.action === "account.split" ? change.account : "", outcome.split.created.map(({ folder }) => folder));
    if (change.action !== "files.delete" && change.action !== "account.delete") return;
    const deleted = "deleted" in outcome && outcome.deleted ? new Set(outcome.deleted.map((path) => `${change.account}/${path}`)) : null;
    const isGone = (id: string) => (change.action === "account.delete" ? id.startsWith(`${change.account}/`) : deleted?.has(id) === true);
    const files = (listingRef.current?.files ?? []).filter((file) => isGone(file.id));
    thumbsRef.current?.forget(files);
    keepRef.current?.release(files);
    changeListing((listing) => withoutFiles(listing, new Set(files.map((file) => file.id))));
    // Its own copies, as they were when it was deleted here, and only now that the PC's are in the Recycle Bin.
    const here = own.filter((path) => isGone(`${change.account}/${path}`)).map((path): [string, string] => [change.account, path]);
    if (here.length > 0) void deleteOwnFiles(here).catch((error: unknown) => console.warn("Couldn't delete the phone's copies.", error));
  };
  // The first list after pairing, or after the update that brought "New", is where the phone starts: all seen. After
  // that, an album a list the PC has just sent no longer has is let go of; kept aside for this run of the app, so
  // one that comes back (a list read while a rename was out, say) has what was seen in it again.
  useEffect(() => {
    if (booting || !listing || !shown) return;
    changePrefs((current) => {
      if (!current.seen) return { ...current, seen: seenAlbums(albumCards(shown)) };
      let seen = current.seen;
      for (const { folder } of listing.accounts) {
        const kept = letGo.current[folder];
        if (kept && !(folder in seen)) seen = { ...seen, [folder]: kept };
      }
      if (listing === fetchedListing.current) {
        const listed = keepListedAlbums(seen, shown);
        for (const folder of Object.keys(seen)) if (!(folder in listed)) letGo.current[folder] = seen[folder]!;
        seen = listed;
      }
      return seen === current.seen ? current : { ...current, seen: { ...seen } };
    });
  }, [booting, listing, shown, changePrefs]);

  const setColumns = useCallback((columns: Columns) => changePrefs((current) => ({ ...current, columns })), [changePrefs]);
  const setHomeColumns = useCallback((homeColumns: HomeColumns) => changePrefs((current) => ({ ...current, homeColumns })), [changePrefs]);
  const setPinchMode = useCallback((pinchMode: PinchMode) => changePrefs((current) => ({ ...current, pinchMode })), [changePrefs]);
  const setAlbumTransition = useCallback((albumTransition: AlbumTransition) => changePrefs((current) => ({ ...current, albumTransition })), [changePrefs]);
  const setHistoryFilter = useCallback(
    (historyFilter: HistoryFilter) => changePrefs((current) => ({ ...current, historyFilter })),
    [changePrefs],
  );

  const setVideoPrefs = useCallback(
    (change: Partial<Pick<Prefs, "videoAutoplay" | "videoMuted">>) => changePrefs((current) => ({ ...current, ...change })),
    [changePrefs],
  );

  const saveThumbs = useCallback(() => changePrefs((current) => ({ ...current, thumbs: saveAllThumbs(current.thumbs) })), [changePrefs]);
  const stopThumbs = useCallback(() => changePrefs((current) => ({ ...current, thumbs: STOPPED_THUMBS })), [changePrefs]);
  const setKeepUpThumbs = useCallback(
    (keepUp: boolean) => changePrefs((current) => ({ ...current, thumbs: { ...current.thumbs, keepUp } })),
    [changePrefs],
  );
  const clearThumbs = useCallback(async () => {
    const current = sessionRef.current;
    const engine = thumbsRef.current;
    if (!current || !engine) return;
    stopThumbs();
    await engine.stop();
    // Unpaired while it waited: that deletes everything itself, and a new pairing's files are not for wiping.
    if (sessionRef.current !== current) return;
    wipeThumbs();
    engine.load([]);
    engine.start();
  }, [stopThumbs]);

  const setPauseOnBatterySaver = useCallback(
    (pauseOnBatterySaver: boolean) => changePrefs((current) => ({ ...current, pauseOnBatterySaver })),
    [changePrefs],
  );
  const setGroupPosts = useCallback((groupPosts: boolean) => changePrefs((current) => ({ ...current, groupPosts })), [changePrefs]);
  const setPhoneBadge = useCallback((phoneBadge: boolean) => changePrefs((current) => ({ ...current, phoneBadge })), [changePrefs]);
  const setUpdateWith = useCallback((updateWith: UpdateWith) => changePrefs((current) => ({ ...current, updateWith })), [changePrefs]);
  const setAwayUpdates = useCallback((awayUpdates: AwayUpdates) => changePrefs((current) => ({ ...current, awayUpdates })), [changePrefs]);
  const setKeep = useCallback(
    (change: (current: KeepPrefs) => KeepPrefs) => {
      changePrefs((current) => {
        const keepNext = change(current.keep);
        return keepNext === current.keep ? current : { ...current, keep: keepNext };
      });
    },
    [changePrefs],
  );
  const pinFilesNow = useCallback(
    (files: readonly OfflineIndexFile[], on: boolean, quality?: KeepQuality) => setKeep((current) => pinFiles(current, files, on, Date.now(), quality)),
    [setKeep],
  );
  const keepAccountNow = useCallback((folder: string, rule: KeepAccount | null) => setKeep((current) => keepAccount(current, folder, rule)), [setKeep]);
  const keepOpened = useCallback((file: OfflineIndexFile) => setKeep((current) => noteOpened(current, file, Date.now())), [setKeep]);
  const clearKept = useCallback(
    (stop = false) => {
      // A favorite or account file that was opened too is kept on as an opened file, so it isn't deleted and fetched
      // again: only one the opened files' limit still has room for, as the plan after this change will pick them.
      const listed = shownRef.current;
      // As the plan sees the list: a file this phone downloaded itself is here already.
      const opened = stop && listed ? openedAfterStop(listed.files.filter((file) => !phoneCopyOf(file.id)), prefs.keep) : new Set<string>();
      if (stop) setKeep((current) => ({ ...current, pinned: {}, qualities: {}, accounts: {}, favorites: false }));
      keepRef.current?.clear(stop, "opened", (file) => opened.has(file.id));
    },
    [setKeep, prefs.keep],
  );
  const clearOpened = useCallback(() => {
    setKeep((current) => (Object.keys(current.opened).length === 0 ? current : { ...current, opened: {} }));
    keepRef.current?.forget("opened");
  }, [setKeep]);
  const setSaveOptions = useCallback(
    (change: Partial<Pick<Prefs, "onlyWhenCharging" | "onlyUnmetered" | "saveInBackground">>) => changePrefs((current) => ({ ...current, ...change })),
    [changePrefs],
  );

  // What this phone keeps whole follows the library it shows, Drive's files included while it reads Drive. Nothing is
  // chosen before there is a list: an empty one would let everything kept go. Planning waits until after the first paint
  // so scanning favorites and rules never delays hiding the launch screen; until then `wantedReady` stays false and
  // nothing kept on this phone is touched.
  const [keepReady, setKeepReady] = useState(false);
  useEffect(() => {
    if (booting || keepReady) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setKeepReady(true), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [booting, keepReady]);
  const keepChoices = prefs.keep;
  // Finding favorites reads every file of the accounts that have one, so only when they are kept and after first paint.
  const keepsFavorites = keepReady && keepChoices.favorites;
  const favorites = useMemo(() => (shown && keepsFavorites ? favoritesOf(shown).source : NO_FAVORITES), [shown, keepsFavorites]);
  const keptByNow = useCallback((file: OfflineIndexFile) => keptBy(keepChoices, file, ({ id }) => favorites.has(id)), [keepChoices, favorites]);
  useEffect(() => {
    // Prefs that couldn't be read say nothing of what was chosen, and defaults would let everything kept go.
    if (!keepReady || !keep || !shown || shown.files.length === 0 || prefsUnreadable()) return;
    // A file this phone downloaded itself is here already.
    const files = shown.files.filter((file) => !phoneCopyOf(file.id));
    const { wanted, letGo } = keepPlan(files, keepChoices, (file) => favorites.has(file.id));
    // What the person let go of goes at once: what the choices before wanted of this same list and now don't. A file
    // that only went missing from the list is not let go of; the engine keeps it a while first.
    const released = new Set<string>();
    const last = lastKeepPlan.current;
    if (last && (last.keep !== keepChoices || last.favorites !== favorites)) {
      const now = new Set(wanted.map(({ file }) => fileKey(file)));
      for (const { file } of keepPlan(files, last.keep, (file) => last.favorites.has(file.id)).wanted) {
        const key = fileKey(file);
        if (!now.has(key)) released.add(key);
      }
    }
    if (letGo.length > 0) {
      const gone = new Set(letGo);
      for (const file of files) if (gone.has(file.id)) released.add(fileKey(file));
    }
    lastKeepPlan.current = { keep: keepChoices, favorites };
    keep.setWanted(wanted, released);
    if (letGo.length > 0) {
      setKeep((current) => {
        const opened = { ...current.opened };
        for (const id of letGo) delete opened[id];
        return { ...current, opened };
      });
    }
  }, [keepReady, keep, shown, favorites, keepChoices, setKeep]);
  // Drive's list arrived or went: a kept file may come from it now.
  useEffect(() => {
    keep?.nudge();
  }, [keep, driveReady]);

  const renewListing = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    await inFlight.current?.job;
    const base = listingRef.current;
    const asked = splits.current.asking();
    const result = await fetchListing(current, null);
    if (sessionRef.current !== current) return;
    if (result.kind !== "listing") throw new Error("The PC didn't send its library list. Try again.");
    // Changed on this phone meanwhile: the answer may be from before that, so it is asked for again as after any change.
    if (listingRef.current !== base) return refreshAfterChange();
    followSplits(result.listing, asked);
    fetchedListing.current = result.listing;
    listingRef.current = result.listing;
    setListing(result.listing);
    keepListing(result.listing);
    flushListing();
  }, [refreshAfterChange, keepListing, flushListing, followSplits]);

  const resetSettings = useCallback(() => {
    changePrefs(resetPrefs);
  }, [changePrefs]);

  const setDriveOff = useCallback(
    async (off: boolean) => {
      const current = sessionRef.current;
      if (!current) return;
      driveOff.current = off;
      changePrefs((saved) => ({ ...saved, driveOff: off }));
      if (off) await syncDriveAccess(current, false);
      else await refreshAfterChange();
    },
    [changePrefs, refreshAfterChange],
  );

  const setFavorite = useCallback(
    async (account: string, keys: readonly string[], on: boolean) => {
      const current = sessionRef.current;
      if (!current) return;
      const at = Date.now();
      if (awayRef.current) {
        changePending(queueFavorites(pendingRef.current, account, keys, on, at));
        // Where favorites are kept whole, this one is fetched from Google Drive now.
        keepRef.current?.nudge();
        return;
      }
      changePending(dropFavorites(pendingRef.current, account, keys));
      const before = new Set(listingRef.current?.accounts.find((item) => item.folder === account)?.favorites);
      const changed = keys.filter((key) => before.has(key) !== on);
      changeListing((listing) => withFavorites(listing, account, changed, on));
      try {
        // An older change still on its way to the PC must not land after this one.
        await sendingFavorites.current?.catch(() => {});
        await saveFavorites(current, account, keys, on);
        // Where favorites are kept whole, this one is fetched while the PC is sure to be there.
        keepRef.current?.nudge();
      } catch (error) {
        if (sessionRef.current !== current) return;
        changeListing((listing) => withFavorites(listing, account, changed, !on));
        if (error instanceof ApiError && error.kind === "unreachable") {
          changePending(queueFavorites(pendingRef.current, account, keys, on, at));
          return;
        }
        throw error;
      } finally {
        void refreshAfterChange();
      }
    },
    [changeListing, changePending, refreshAfterChange],
  );

  const removeFiles = useCallback(
    (files: readonly OfflineIndexFile[]) => {
      thumbsRef.current?.forget(files);
      keepRef.current?.release(files);
      changeListing((listing) => withoutFiles(listing, new Set(files.map((file) => file.id))));
      void refreshAfterChange();
    },
    [changeListing, refreshAfterChange],
  );

  const isOnPc = useCallback((id: string) => onPcById(listingRef.current).has(id), []);
  const deleteFilesLater = useCallback((files: readonly OfflineIndexFile[]) => {
    const known = onPcById(listingRef.current);
    const byAccount = new Map<string, { path: string; v: string }[]>();
    for (const { id, account } of files) {
      // The version as the PC told it: that is what it is compared with there.
      const file = known.get(id);
      if (file) byAccount.set(account, [...(byAccount.get(account) ?? []), { path: id.slice(account.length + 1), v: file.v }]);
    }
    const own = (account: string, paths: readonly { path: string }[]) => paths.filter(({ path }) => phoneCopyOf(`${account}/${path}`)).map(({ path }) => path);
    const undo = [...byAccount].map(([account, some]) => queueChange({ action: "files.delete", account, files: some }, own(account, some)));
    return () => undo.reverse().forEach((back) => back());
  }, []);
  const deleteFolderLater = useCallback((folder: string) => {
    const files = (listingRef.current?.files ?? []).filter((file) => file.account === folder);
    const own = phoneNow().files.filter((file) => file.folder.toLowerCase() === folder.toLowerCase()).map(({ path }) => path);
    return queueChange({ action: "account.delete", account: folder, saw: { files: files.length, stamp: filesStamp(files, folder) } }, own);
  }, []);

  const noteVideoDuration = useCallback(
    (file: Pick<OfflineIndexFile, "id" | "v" | "duration">, seconds: number) => {
      if (file.duration !== undefined || !Number.isFinite(seconds) || seconds <= 0 || seconds > 60 * 60 * 24) return;
      const rounded = Math.max(0.1, Math.round(seconds * 10) / 10);
      const key = `${file.id}|${file.v}`;
      setLearnedDurations((current) => (current[key] === rounded ? current : { ...current, [key]: rounded }));
      changeListing((current) => withDuration(current, file.id, file.v, rounded));
    },
    [changeListing],
  );

  const waitingFavorites = pendingFavorites.length;
  const value = useMemo(
    () => ({
      access,
      lastAccess,
      thumbs,
      saveThumbs,
      stopThumbs,
      setKeepUpThumbs,
      clearThumbs,
      setPauseOnBatterySaver,
      setGroupPosts,
      setPhoneBadge,
      setUpdateWith,
      setAwayUpdates,
      keep,
      setKeep,
      keptBy: keptByNow,
      pinFiles: pinFilesNow,
      keepAccount: keepAccountNow,
      keepOpened,
      clearKept,
      clearOpened,
      renewListing,
      resetSettings,
      setDriveOff,
      waitingFavorites,
      setSaveOptions,
      setFavorite,
      removeFiles,
      isOnPc,
      deleteFilesLater,
      deleteFolderLater,
      booting,
      session,
      listing: shown,
      problem,
      offline,
      refreshing,
      connection,
      unpairedReason,
      prefs,
      pairWith,
      pairAgain,
      unpair,
      refresh,
      setSort,
      setView,
      markOpened,
      markSeen,
      albumRenamed,
      albumSplit,
      setColumns,
      setHomeColumns,
      setPinchMode,
      setAlbumTransition,
      setHistoryFilter,
      setVideoPrefs,
      noteVideoDuration,
      changed: refreshAfterChange,
    }),
    [
      booting,
      session,
      shown,
      problem,
      offline,
      refreshing,
      connection,
      unpairedReason,
      prefs,
      access,
      lastAccess,
      thumbs,
      saveThumbs,
      stopThumbs,
      setKeepUpThumbs,
      clearThumbs,
      setPauseOnBatterySaver,
      setGroupPosts,
      setPhoneBadge,
      setUpdateWith,
      setAwayUpdates,
      keep,
      setKeep,
      keptByNow,
      pinFilesNow,
      keepAccountNow,
      keepOpened,
      clearKept,
      clearOpened,
      renewListing,
      resetSettings,
      setDriveOff,
      waitingFavorites,
      setSaveOptions,
      setFavorite,
      removeFiles,
      isOnPc,
      deleteFilesLater,
      deleteFolderLater,
      pairWith,
      pairAgain,
      unpair,
      refresh,
      setSort,
      setView,
      markOpened,
      markSeen,
      albumRenamed,
      albumSplit,
      setColumns,
      setHomeColumns,
      setPinchMode,
      setAlbumTransition,
      setHistoryFilter,
      setVideoPrefs,
      noteVideoDuration,
      refreshAfterChange,
    ],
  );
  awayRef.current = away;
  const media = useMemo(() => ({ session, connection, thumbs, away }), [session, connection, thumbs, away]);
  return (
    <LibraryContext value={value}>
      <MediaContext value={media}>{children}</MediaContext>
    </LibraryContext>
  );
}

/** The PC's own list by file id, made once for each list, and only when it is asked for. */
let byId: { listing: Listing; files: ReadonlyMap<string, OfflineIndexFile> } | null = null;
function onPcById(listing: Listing | null): ReadonlyMap<string, OfflineIndexFile> {
  if (!listing) return NO_FAVORITES;
  if (byId?.listing !== listing) byId = { listing, files: new Map(listing.files.map((file) => [file.id, file])) };
  return byId.files;
}

/** `prefs` with what is in `folder` now noted as seen: the same object when nothing changed or nothing is kept yet. */
function withSeen(prefs: Prefs, listing: Listing | null, folder: string): Prefs {
  if (!prefs.seen || !listing) return prefs;
  const now = seenAlbum(listing, folder);
  const before = prefs.seen[folder];
  if (!now || (before && before.files === now.files && before.newestAt === now.newestAt && before.newestKey === now.newestKey)) return prefs;
  return { ...prefs, seen: { ...prefs.seen, [folder]: now } };
}

/** Files still on their way would arrive in the folder they were in, so a split waits for them. */
const mayGo = (change: QueuedChange) => change.action !== "account.split" || !hasUnsent(change.account);

/** Everything a pairing saved on this phone, for unpairing or pairing with another PC. */
async function wipeEverything(keepDrivePair = false): Promise<void> {
  forgetNewPosts();
  forgetAnswers();
  forgetCaptions();
  forgetQueue();
  forgetLooks();
  forgetOutbox();
  await Promise.allSettled([
    forgetEverything(),
    Image.clearDiskCache(),
    Image.clearMemoryCache(),
    import("./media-ready").then(({ forgetPreparedMedia }) => forgetPreparedMedia()),
    import("../gallery/thumb").then(({ clearThumbCaches }) => clearThumbCaches()),
    forgetDrive(keepDrivePair),
    (async () => {
      wipeThumbs();
      wipeKeptFiles();
      clearExports();
    })(),
  ]);
}
