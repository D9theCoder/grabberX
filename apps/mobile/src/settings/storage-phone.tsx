import { Image } from "expo-image";
import { useEffect, useState, useSyncExternalStore } from "react";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { MB, sizeLabel } from "@grabberx/shared/lib/storage";
import type { SizeRange } from "@grabberx/shared/lib/storage";
import { emptyDriveRoom, setDriveRoom } from "../../modules/drive-viewer";
import type { DriveRoomKind } from "../../modules/drive-viewer";
import { phoneDownloadsAvailable, removePhoneEngine } from "../../modules/phone-downloads";
import { emptyCopies, importsLsfg, keepsCopies, keepsPlayedCopies, setCopyLimit, setPlayedCopyLimit } from "../../modules/smooth-motion";
import { needsSecurePairing } from "../core/api";
import { STANDARD_GLASS } from "../core/glass-settings";
import { keepSummary, keptOnPurpose, openedSummary, toMB, whenSummary } from "../core/storage";
import { INITIAL_THUMBS, thumbsLine } from "../core/thumb-engine";
import { useDrive } from "../state/drive";
import { useKeepSnapshot } from "../state/keep";
import { useLibrary } from "../state/library-context";
import { removeImported } from "../state/lsfg";
import { mayShowNotification } from "../state/phone";
import { clearPlayedVideos, setVideoRoom, videoPlayers } from "../state/media-ready";
import { usePhoneSizes } from "../state/phone-sizes";
import type { PhoneSizes } from "../state/phone-sizes";
import { defaultSmooth, setSmooth, useSmooth } from "../state/smooth";
import { stopPhoneCopies } from "../state/phone-copies";
import { checkCopies, clearPlayedSmoothed } from "../state/smooth-copies";
import { loadVideoRoom, VIDEO_ROOM } from "../state/storage";
import { TextButton } from "../ui/controls";
import { openScreen } from "../ui/go";
import { Group, Row, SwitchRow } from "../ui/group";
import { useLook } from "../ui/look";
import { EraseIcon } from "../ui/menu-icons";
import { confirm, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { SizeSheet } from "../ui/size-limit";
import type { SizeLimit } from "../ui/size-limit";
import type { StorageProps } from "./storage";
import { StorageOverview } from "./storage-overview";

const NO_SYNC = () => () => {};
const NOTHING = () => INITIAL_THUMBS;
/** How often the size of the thumbnails is read again while they are being saved. */
const GROWING_MS = 5000;

/** Glide's own limit for the pictures it has loaded, which can't be set. */
const PICTURES_MB = 250;
const SMOOTH_ROOM: SizeRange = { minMB: 256, maxMB: 102_400 };
const DRIVE_ROOM: SizeRange = { minMB: 128, maxMB: 102_400 };
const OPENED_ROOM: SizeRange = { minMB: 100, maxMB: 1_000_000 };

const UNUSED_FIRST = "Those not used for longest go first.";

export function PhoneStorageSettings({ form, shown, say }: StorageProps) {
  const library = useLibrary();
  const { prefs, thumbs, saveThumbs, stopThumbs, setKeepUpThumbs, clearThumbs, keep, setKeep, clearKept, clearOpened, renewListing, resetSettings, setDriveOff, unpair, waitingFavorites, access, session } = library;
  const { setLook, setGlassSettings } = useLook();
  const drive = useDrive();
  const keepState = useKeepSnapshot(keep);
  // Opened files are a cache of their own; Kept files are those kept on purpose.
  const kept = keptOnPurpose(keepState);
  const opened = { held: keepState.openedHeld, bytes: keepState.openedBytes };
  const saved = useSyncExternalStore(thumbs?.subscribe ?? NO_SYNC, thumbs?.snapshot ?? NOTHING);
  const { sizes, reload } = usePhoneSizes(shown);
  const { keepPlayed, keepPhoneLive } = useSmooth();
  const [limit, setLimit] = useState<SizeLimit | null>(null);
  const [askKept, setAskKept] = useState(false);
  const [busy, setBusy] = useState(false);
  // Kept in step with its file, which is read only as the app starts.
  const [videoRoom, setRoom] = useState(loadVideoRoom);
  const { away } = form;
  const free = sizes?.free ?? null;
  const { working } = saved;
  const saveAll = () => {
    saveThumbs();
    // It takes a while, and goes on with the app off the screen, where only a notification shows it.
    if (prefs.saveInBackground) void mayShowNotification();
  };
  useEffect(() => {
    if (!shown || !working) return;
    const timer = setInterval(() => void reload(), GROWING_MS);
    return () => {
      clearInterval(timer);
      void reload();
    };
  }, [shown, working, reload]);

  /** One at a time: two of these could otherwise work on the same files. */
  async function act(job: () => Promise<unknown>, done: string | null) {
    if (busy) return;
    setBusy(true);
    try {
      await job();
      if (done) say(done);
    } catch (error) {
      say(error instanceof Error ? error.message : "That didn't work. Try again.", true);
    }
    await reload().catch(() => {});
    setBusy(false);
  }

  const ask = (title: string, body: string, job: () => Promise<unknown>, done: string | null, action = "Clear") =>
    confirm({ title, body, action, onConfirm: () => void act(job, done) });

  const used = (bytes: number | undefined, limitMB?: number | null) =>
    bytes === undefined ? "Reading…" : limitMB ? `${formatBytes(bytes)} of ${sizeLabel(limitMB)}` : formatBytes(bytes);

  const clearButton = (name: string, off: boolean, onPress: () => void, label = "Clear") => (
    <TextButton label={label} accessibilityLabel={`${label} ${name}`} disabled={busy || off} onPress={onPress} />
  );

  const driveRow = (kind: DriveRoomKind, label: string, title: string) => {
    const room = sizes?.drive?.[kind];
    return (
      <Row
        key={kind}
        label={label}
        hint={used(room?.bytes, room && toMB(room.limit))}
        onPress={
          room &&
          (() =>
            setLimit({
              title,
              value: toMB(room.limit),
              range: DRIVE_ROOM,
              usedBytes: room.bytes,
              freeBytes: free,
              first: `${UNUSED_FIRST} Google Drive keeps everything.`,
              onSave: (mb) => void act(() => setDriveRoom(kind, mb! * MB), "Limit saved"),
            }))
        }
      >
        {clearButton(label, !room?.bytes, () =>
          ask(`Clear ${label}?`, `This frees ${formatBytes(room?.bytes ?? 0)} on this phone. They are fetched again when you look at them. Nothing on Google Drive is touched.`, () => emptyDriveRoom(kind), `${label} cleared`),
        )}
      </Row>
    );
  };

  const smoothLimitMB = sizes?.smoothLimit ? toMB(sizes.smoothLimit) : null;
  const playedLimitMB = sizes?.smoothPlayedLimit ? toMB(sizes.smoothPlayedLimit) : null;
  const playedBytes = sizes?.smoothPlayed ?? undefined;
  const driveHint = prefs.driveOff
    ? "Removed from this phone."
    : drive.held
      ? "The sign-in and the keys that open your Drive files without the PC."
      : needsSecurePairing(session)
        ? "Not on this phone. It has to be paired again first, in Settings → Drive."
        : "Not on this phone. The PC decides, in Settings → Phones.";

  return (
    <>
      <StorageOverview
        items={overviewItems(sizes, kept.bytes, opened.bytes)}
        read={sizes !== null}
        where="this phone"
        free={free}
        footer="Files this phone downloaded itself aren't counted here, and nothing here deletes them."
      />

      <Group title="What to save">
        <Row label="Kept files" hint={keepSummary(prefs.keep)} onPress={() => openScreen("/storage-kept")} />
        <Row label="When to save" hint={whenSummary(prefs)} onPress={() => openScreen("/storage-when")} />
      </Group>

      <Group
        title="Thumbnails"
        footer="With them on this phone, albums show at once, at home and away. Those that aren't here come from Google Drive while you're away, if this phone may view it."
      >
        <Row label="On this phone" hint={sizes ? thumbsLine(saved, prefs.thumbs.saving, formatBytes(sizes.thumbs), prefs.saveInBackground) : "Reading…\n "}>
          {clearButton("thumbnails", !thumbs || !sizes?.thumbs, () =>
            ask(
              "Clear thumbnails?",
              `This frees ${formatBytes(sizes?.thumbs ?? 0)}. Pictures load from the PC or Google Drive as you look at them, and no thumbnails are saved until you choose it again.`,
              clearThumbs,
              "Thumbnails cleared",
            ),
          )}
        </Row>
        <Row label="Save all thumbnails" hint="Starts now, on any network, and goes on where it stopped if you leave.">
          {prefs.thumbs.saving ? (
            <TextButton
              label="Stop"
              accessibilityLabel="Stop saving thumbnails"
              onPress={() => {
                stopThumbs();
                say("Stopped. Keep thumbnails up to date is off too.");
              }}
            />
          ) : (
            <TextButton label="Save" accessibilityLabel="Save all thumbnails" disabled={!thumbs || (saved.total > 0 && saved.done >= saved.total)} onPress={saveAll} />
          )}
        </Row>
        <SwitchRow
          label="Keep thumbnails up to date"
          hint="Saves those of new files by itself, as When to save says."
          value={prefs.thumbs.keepUp === true}
          onChange={setKeepUpThumbs}
        />
      </Group>

      <Group title="Saved here">
        <Row label="Kept files" hint={formatBytes(kept.bytes)}>
          {clearButton("kept files", kept.held === 0, () => setAskKept(true))}
        </Row>
      </Group>

      <Group title="Cached" footer="Kept so things open faster. Each is fetched again when it is needed.">
        {keepsCopies ? (
          <Row
            label="Smooth videos"
            hint={used(sizes?.smooth, smoothLimitMB)}
            onPress={
              sizes && smoothLimitMB !== null
                ? () =>
                    setLimit({
                      title: "Limit for smooth videos",
                      value: smoothLimitMB,
                      range: SMOOTH_ROOM,
                      usedBytes: sizes.smooth,
                      freeBytes: free,
                      room: { fixedBytes: sizes.smoothByHand },
                      first: `${UNUSED_FIRST} Videos you cached yourself stay.`,
                      onSave: (mb) => void act(() => setCopyLimit(mb! * MB), "Limit saved"),
                    })
                : undefined
            }
          >
            {clearButton("smooth videos", !sizes?.smooth, () =>
              ask(
                "Clear smooth videos?",
                `This frees ${formatBytes(sizes?.smooth ?? 0)}. The ones you cached to play without the PC go too, while played smooth videos stay. Your PC keeps its own, and each is fetched again when you play it at home.`,
                async () => {
                  await emptyCopies();
                  await checkCopies();
                },
                "Smooth videos cleared",
              ),
            )}
          </Row>
        ) : null}
        {keepsPlayedCopies ? (
          <Row
            label="Played smooth videos"
            hint={`${used(playedBytes, playedLimitMB)}${keepPlayed || keepPhoneLive ? "" : ". Not kept now: turn it on in Settings, Motion"}`}
            onPress={
              sizes && playedLimitMB !== null
                ? () =>
                    setLimit({
                      title: "Limit for played smooth videos",
                      value: playedLimitMB,
                      range: SMOOTH_ROOM,
                      usedBytes: sizes.smoothPlayed,
                      freeBytes: free,
                      first: "Those played longest ago go first. Videos you cache yourself don't count.",
                      onSave: (mb) => void act(() => setPlayedCopyLimit(mb! * MB).then(checkCopies), "Limit saved"),
                    })
                : undefined
            }
          >
            {clearButton("played smooth videos", !sizes?.smoothPlayed, () =>
              ask(
                "Clear played smooth videos?",
                `This frees ${formatBytes(sizes?.smoothPlayed ?? 0)}. Videos you cached yourself stay. Your PC keeps its own, and each is kept again the next time you play it.`,
                () => {
                  // The ones waiting to be saved from this phone's own smoothing go too.
                  stopPhoneCopies();
                  return clearPlayedSmoothed();
                },
                "Played smooth videos cleared",
              ),
            )}
          </Row>
        ) : null}
        <Row
          label="Played videos"
          hint={used(sizes?.played, videoRoom)}
          onPress={() =>
            setLimit({
              title: "Limit for played videos",
              value: videoRoom,
              range: VIDEO_ROOM,
              usedBytes: sizes?.played ?? null,
              freeBytes: free,
              first: UNUSED_FIRST,
              onSave: (mb) =>
                void act(async () => {
                  setRoom(mb!);
                  say((await setVideoRoom(mb!)) ? "Limit saved" : "Limit saved. It counts from the next time grabberX starts.");
                }, null),
            })
          }
        >
          {clearButton("played videos", !sizes?.played, () =>
            ask(
              "Clear played videos?",
              `This frees ${formatBytes(sizes?.played ?? 0)}. A video loads from the PC again the next time you play it.`,
              async () => {
                if (!(await clearPlayedVideos())) throw new Error("Close any video that is open, then try again.");
              },
              "Played videos cleared",
            ),
          )}
        </Row>
        <Row
          label="Opened files"
          hint={openedSummary(prefs.keep, opened.bytes)}
          onPress={
            prefs.keep.autoOpened === "off"
              ? undefined
              : () =>
                  setLimit({
                    title: "Limit for opened files",
                    value: prefs.keep.openedLimitMB,
                    range: OPENED_ROOM,
                    usedBytes: opened.bytes,
                    freeBytes: free,
                    first: "Files opened longest ago go first. Files you keep by hand, favorites and kept accounts don't count.",
                    onSave: (mb) => setKeep((current) => ({ ...current, openedLimitMB: mb! })),
                  })
          }
        >
          {clearButton("opened files", opened.held === 0, () =>
            ask(
              "Clear opened files?",
              `This frees ${formatBytes(opened.bytes)}. Files you keep by hand, favorites and kept accounts stay.${prefs.keep.autoOpened === "off" ? "" : " A file is kept again the next time you open it."}`,
              async () => clearOpened(),
              "Opened files cleared",
            ),
          )}
        </Row>
        {drive.held ? driveRow("files", "Opened Drive files", "Limit for opened Drive files") : null}
        {drive.held ? driveRow("thumbs", "Drive thumbnails", "Limit for Drive thumbnails") : null}
        <Row label="Pictures looked at" hint={sizes ? `${formatBytes(sizes.pictures)}, up to ${sizeLabel(PICTURES_MB)}` : "Reading…"}>
          {clearButton("pictures looked at", !sizes?.pictures, () =>
            ask("Clear pictures looked at?", `This frees ${formatBytes(sizes?.pictures ?? 0)}. Pictures load again as you look at them.`, () => Image.clearDiskCache(), "Pictures cleared"),
          )}
        </Row>
      </Group>

      <Group title="App data">
        <Row label="Library list" hint={`${used(sizes?.listing)}\n${away ? "What your albums hold, as the PC last told it." : "What your albums hold, so they open without the PC."}`}>
          {away
            ? null
            : clearButton("library list", !sizes?.listing, () =>
                ask("Clear the library list?", "It is read from the PC again at once. Your files, favorites and what is saved on this phone stay.", renewListing, "The library list was read again"),
              )}
        </Row>
        <Row label="App settings" hint="Look, sorting, playback and when to save.">
          {clearButton(
            "app settings",
            false,
            () =>
              ask(
                "Reset app settings?",
                "The look, sorting, playback, smooth motion and when to save go back to how they started. What you keep on this phone, its limits and the PC's settings stay. This can't be undone.",
                async () => {
                  resetSettings();
                  setGlassSettings(STANDARD_GLASS);
                  setSmooth(defaultSmooth());
                  videoPlayers.drain();
                  setLook("classic");
                },
                "App settings reset",
                "Reset",
              ),
            "Reset",
          )}
        </Row>
        <Row label="Google Drive access" hint={driveHint}>
          {prefs.driveOff
            ? // Only the PC can give it again.
              away
              ? null
              : clearButton("Google Drive access", false, () => void act(() => setDriveOff(false), access.canUseDrive ? "This phone can open Google Drive again" : "Turn on Google Drive for this phone on the PC too"), "Get again")
            : clearButton(
                "Google Drive access",
                !drive.held,
                () =>
                  ask(
                    "Remove Google Drive from this phone?",
                    "The sign-in, the keys and the Drive files cached here are deleted, so this phone can't open your files without the PC. Nothing on Google Drive changes. You can get access again here while the PC is in reach.",
                    () => setDriveOff(true),
                    "Google Drive removed from this phone",
                    "Remove",
                  ),
                "Remove",
              )}
        </Row>
        {phoneDownloadsAvailable ? (
          <Row label="gallery-dl on this phone" hint={!sizes ? "Reading…" : sizes.engine ? `${formatBytes(sizes.engine)}. Downloads without the PC.` : "Not here. It is fetched with your next download."}>
            {clearButton(
              "gallery-dl",
              !sizes?.engine,
              () =>
                ask(
                  "Remove gallery-dl?",
                  "It is fetched again with your next download on this phone, about 1 MB. Files it downloaded, sign-ins and the list of what you have stay.",
                  async () => {
                    if (!(await removePhoneEngine())) throw new Error("A download is using gallery-dl. Try again when it is done.");
                  },
                  "gallery-dl removed",
                  "Remove",
                ),
              "Remove",
            )}
          </Row>
        ) : null}
        {importsLsfg ? (
          <Row label="LSFG from Lossless.dll" hint={!sizes ? "Reading…" : sizes.lsfg ? formatBytes(sizes.lsfg) : "Not here. Choose the file in Settings, Motion."}>
            {clearButton(
              "LSFG from Lossless.dll",
              !sizes?.lsfg,
              () =>
                ask(
                  "Remove LSFG from this phone?",
                  "Your PC's is used if it sent any. To have this one again, choose Lossless.dll again.",
                  async () => {
                    await removeImported();
                    videoPlayers.drain();
                  },
                  "LSFG removed",
                  "Remove",
                ),
              "Remove",
            )}
          </Row>
        ) : null}
        <Row label="Pairing" hint="Signs this phone out of the PC and removes what it saved.">
          {clearButton("this phone", false, () => confirmUnpair(waitingFavorites, unpair), "Unpair")}
        </Row>
      </Group>

      <SizeSheet limit={limit} onClose={() => setLimit(null)} />
      <Menu open={askKept} onClose={() => setAskKept(false)}>
        <SheetHeading>{`Clear ${formatBytes(kept.bytes)} of kept files?`}</SheetHeading>
        <SheetRow
          label="Clear, then save again"
          hint="Files you still keep come back, from the PC or Google Drive."
          icon={EraseIcon}
          onPress={() => {
            setAskKept(false);
            void act(async () => clearKept(), "Kept files cleared. Those you still keep are saved again.");
          }}
        />
        <SheetRow
          danger
          label="Clear and stop keeping"
          hint="Also forgets what you chose to keep: favorites, accounts and those kept by hand. Stars and opened files stay."
          icon={EraseIcon}
          onPress={() => {
            setAskKept(false);
            void act(async () => clearKept(true), "Kept files cleared. Nothing is kept until you choose it again.");
          }}
        />
        <SheetRow label="Cancel" onPress={() => setAskKept(false)} />
      </Menu>
    </>
  );
}

/** In this order always, so each keeps its color. The app's own data comes last. */
function overviewItems(sizes: PhoneSizes | null, kept: number, opened: number) {
  return [
    { label: "Thumbnails", bytes: sizes?.thumbs ?? 0 },
    { label: "Kept files", bytes: kept },
    { label: "Smooth videos", bytes: sizes?.smooth ?? 0 },
    { label: "Played smooth videos", bytes: sizes?.smoothPlayed ?? 0 },
    { label: "Played videos", bytes: sizes?.played ?? 0 },
    { label: "Opened files", bytes: opened },
    { label: "Opened Drive files", bytes: sizes?.drive?.files.bytes ?? 0 },
    { label: "Drive thumbnails", bytes: sizes?.drive?.thumbs.bytes ?? 0 },
    { label: "Pictures looked at", bytes: sizes?.pictures ?? 0 },
    { label: "App data", bytes: (sizes?.listing ?? 0) + (sizes?.engine ?? 0) + (sizes?.lsfg ?? 0) },
  ];
}

function confirmUnpair(waiting: number, unpair: () => Promise<void>) {
  const lost = waiting === 0 ? "" : ` ${formatCount(waiting)} ${waiting === 1 ? "favorite change hasn't" : "favorite changes haven't"} reached the PC yet and will be lost: connect to the PC first to keep ${waiting === 1 ? "it" : "them"}.`;
  confirm({
    title: "Unpair this phone?",
    body: `The saved library list, thumbnails, kept files and Google Drive access are removed from the phone.${lost} Nothing changes on the PC's files. What this phone downloaded itself stays on it, and shows again once it is paired.`,
    action: "Unpair",
    onConfirm: () => void unpair(),
  });
}
