/**
 * One file over the whole screen, as the PC's phone view draws it: swipe sideways for the next file, up for
 * details, down to close. A tap hides or shows the controls; a double tap in the middle of a video plays or pauses it.
 * It opens out of its tile and flies back into it.
 */
import { File } from "expo-file-system";
import { Image } from "expo-image";
import type { ImageLoadEventData, ImageSource } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { setStatusBarStyle } from "expo-status-bar";
import type { VideoPlayer } from "expo-video";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import type { ViewInstance } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ViewerFile } from "@grabberx/shared/gallery/sections";
import { DEFAULT_SPEED, SKIP_SECONDS } from "@grabberx/shared/gallery/video-player";
import { ALGORITHM_CHOICES, ALGORITHMS, ENGINE_LABELS, INTERPOLATION_TARGETS, methodOf, TARGET_LABELS, withAlgorithm, withMethod } from "@grabberx/shared/lib/interpolation";
import { LSFG_HINTS, LSFG_LABELS, LSFG_VERSIONS } from "@grabberx/shared/lib/lsfg";
import { RIFE_PHONE_HINT } from "@grabberx/shared/lib/rife";
import { containRect } from "@grabberx/shared/lib/motion-core";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { canSmooth, hasRife, setSmoothActive } from "../../modules/smooth-motion";
import { originalSource } from "../core/api";
import { resolveVideoSmooth } from "../core/playback-smooth";
import { copyOfFile, stepsAside, whoCanSmooth } from "../core/smooth-copies";
import { smoothTroubleLine } from "../core/smooth-trouble";
import { onScreenCopy } from "../core/on-screen-copy";
import type { OnScreenCopy } from "../core/on-screen-copy";
import { driveWaitWords } from "../core/drive-access";
import { driveCopyOf } from "../core/drive-files";
import { phoneCopyOf } from "../core/phone-files";
import type { Session } from "../core/api";
import type { AccountView } from "../core/library";
import { useDrive } from "../state/drive";
import { isWholeHere, useKept, wholeSource } from "../state/keep";
import { useLibrary } from "../state/library-context";
import { useCoversApp } from "../state/viewing";
import { LSFG_WAITS, syncLsfg, useLsfg } from "../state/lsfg";
import { bufferFor, prepare, readyPicture, releaseViewerMedia, savedCopyClip, usePreparedPicture, videoClipOf, videoPlayers } from "../state/media-ready";
import { triggerHaptic } from "../state/haptics";
import type { VideoClip } from "../state/media-ready";
import { usePhoneSmoothed } from "../state/phone-copies";
import { useCachedCopies, useCopyState, useKeepPlayed } from "../state/smooth-copies";
import { screenRateLine, setSmooth, setSmoothSpeed, useSmooth, useSmoothTrouble } from "../state/smooth";
import { usePcSmooth } from "../state/use-pc-smooth";
import type { Resume } from "../state/use-pc-smooth";
import { MenuAnchor, rememberAnchor, useAnchorBody } from "../ui/anchor";
import { CloseButton, HoldMenu } from "../ui/controls";
import { fly, holdAway, speedAlong, whileLanding } from "../ui/flight";
import type { Flight, ReturningFlight } from "../ui/flight";
import { Backdrop, Glass } from "../ui/glass";
import { ArrowBackIcon, BackIcon, InfoIcon, MoreIcon, PhoneIcon, SaveIcon, SmoothIcon, StarIcon, TrashIcon } from "../ui/icons";
import { openScreen } from "../ui/go";
import { useLook, useMaterialSchemes } from "../ui/look";
import { AutoplayIcon, HaltIcon, KeepIcon, LoopIcon, MonitorIcon, PhotoIcon, RateIcon, ResumeIcon, SendIcon, TuneIcon } from "../ui/menu-icons";
import { BASE, FAST, M3, Pop, QUICK, SPRING } from "../ui/motion";
import { afterClosing, Menu, Sheet, SHEET_EXIT, SheetHeading, SheetRow } from "../ui/overlays";
import { useBackLayer } from "../ui/portal";
import { Text } from "../ui/text";
import { ON_STAGE, STAGE, TOUCH, type } from "../ui/theme";
import { smoothedRows, toggleCached } from "./cache-smoothed";
import { Filmstrip, FILMSTRIP_HEIGHT } from "./filmstrip";
import { askKeep, KEPT_BY } from "./keep-sheet";
import { STAGE_TOUCH, StageButton, StageNote, StageRound, StageTitle } from "./stage-button";
import { copyFor, shapeOf, thumbOf } from "./thumb";
import type { FileActions } from "./use-file-actions";
import { useFullscreen } from "./use-fullscreen";
import { DISMISS_SHRINK, useViewerGestures } from "./use-viewer-gestures";
import type { ViewerMotion } from "./use-viewer-gestures";
import { Buffering, SkipFlash, VIDEO_CONTROLS_HEIGHT, VideoControls, VideoSurface } from "./video";
import { useReadAhead, viewerTitle, ViewerDetails } from "./viewer-info";

/** The black between two pages while swiping. */
const PAGE_GAP = 16;
/** Behind the controls of a full screen video, whose picture can be any color. */
const OVER_VIDEO = "rgba(0,0,0,0.6)";
const BARS = QUICK;
/** Zoomed past this, the screen-sized picture starts to look soft. */
const SHARP_AT = 1.8;
/** As on the PC: each photo of a slideshow stays this long. */
const SLIDESHOW_INTERVAL_MS = 4000;
/** Half the dissolve between two slides: out, then the next one in. */
const SLIDE_FADE_MS = DURATION.dialog;
const SHARPEN_MS = 80;
// How long the filmstrip has to rest on a photo before it is decoded. A finger passing by loads nothing.
const REST_MS = 100;
/** How long a file is looked at before it counts as opened, for keeping opened files. */
const KEEP_AFTER_MS = 1500;
/** A speed change settles before remaking the smoothed player for it. */
const SPEED_SETTLE_MS = 400;

/** The lists of the ⋯ menu, each one deeper than those before it. */
const MENU_ORDER = ["main", "download", "madeOn", "method", "rate"] as const;
type MenuView = (typeof MENU_ORDER)[number];

/** Whether a copy held on this phone was deleted, such as a kept file saved again in another quality. Only files can be asked. */
function fileGone(uri: string): boolean {
  if (!uri.startsWith("file://")) return false;
  try {
    return !new File(uri).exists;
  } catch {
    return false;
  }
}

export interface HeroSpot {
  /** Where the tile is, in the window. */
  rect: Rect;
  /** The picture that tile shows. */
  key: string;
}

export interface ViewerHero {
  /**
   * Where the file's tile is on screen, at once, from what the grid already knows. Null when no tile of it is in
   * sight, or only part of one when `whole` is asked for; undefined while the grid hasn't been measured and only
   * `find` can tell.
   */
  findSync: (fileId: string, whole?: boolean) => HeroSpot | null | undefined;
  /** The same after measuring, scrolling the tile into view first when `reveal`. */
  find: (fileId: string, reveal: boolean) => Promise<HeroSpot | null>;
}

export function Viewer({
  view,
  startIndex,
  actions,
  hero,
  entrance = true,
  onClose,
  onDeleted,
  onLook,
}: {
  view: AccountView;
  startIndex: number;
  actions: FileActions;
  hero?: ViewerHero;
  /** False when the viewer is redrawn in place, as after a delete. */
  entrance?: boolean;
  onClose: () => void;
  /** Without it the viewer has no Delete, as in Favorites. */
  onDeleted?: (index: number, ids: Set<string>) => void;
  /** Each file that comes on screen, but not those the filmstrip only passes. */
  onLook?: (file: ViewerFile) => void;
}) {
  const { session, problem, offline, connection, thumbs, listing, refresh, prefs, setVideoPrefs, keepOpened, keptBy, pinFiles, noteVideoDuration } = useLibrary();
  // A file that has just been kept whole is shown from this phone from then on.
  useKept();
  useCoversApp();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { glass, material, solid } = useLook();
  const [size, setSize] = useState({ width: window.width, height: window.height });
  const [index, setIndex] = useState(startIndex);
  const [bars, setBars] = useState(true);
  const [details, setDetails] = useState(false);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const [menu, setMenu] = useState(false);
  const [speeds, setSpeeds] = useState(false);
  /** The list the menu showed before, which says from which side the next one comes. */
  const menuBefore = useRef<MenuView>("main");
  const [menuView, setView] = useState<MenuView>("main");
  const setMenuView = (next: MenuView) => {
    menuBefore.current = menuView;
    setView(next);
  };
  /** Videos with a cached PC smoothed copy that the user explicitly opted to smooth on this phone instead. */
  const [phoneSmoothIds, setPhoneSmoothIds] = useState<ReadonlySet<string>>(() => new Set());
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState<number>(DEFAULT_SPEED);
  const [smoothSpeed, setSmoothSpeedState] = useState<number>(DEFAULT_SPEED);
  const [scrubbing, setScrubbing] = useState(false);
  // Zoomed in far enough to be worth decoding every pixel.
  const [sharp, setSharp] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [slideshow, setSlideshow] = useState(false);
  const [flash, setFlash] = useState<{ id: number; direction: -1 | 1; seconds: number } | null>(null);
  // Mounted a moment after the flight in has set off, to come up with the bars.
  const [stripped, setStripped] = useState(!entrance);
  const [full, setFull] = useState(false);
  // Goes up with every touch of the controls, which keeps them up a while longer.
  const [touched, setTouched] = useState(0);
  const [bottomChromeHeight, setBottomChromeHeight] = useState(0);
  // Compact viewport (split-screen or pop-out window): drop the filmstrip and tighten chrome so media stays readable.
  const compact = window.height < 520;
  // While the picture is in flight, the pages hold back their own copy of it.
  const [phase, setPhase] = useState<"opening" | "open" | "closing">(entrance ? "opening" : "open");
  // Width over height learned from loaded pictures, for files the PC's listing has no size for.
  const [measured, setMeasured] = useState<Record<string, number>>({});
  // Pictures that arrived in full, from the PC, the phone's cache or a saved copy.
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  // Photos Google Drive didn't give, by the connection they were asked for over.
  const [lost, setLost] = useState<{ connection: number; ids: ReadonlySet<string> }>({ connection: -1, ids: new Set() });
  const [clip, setClip] = useState<{ id: string; key: string; player: VideoPlayer } | null>(null);
  const more = useAnchorBody();
  const stageBox = useRef<Rect | null>(null);
  const entered = useRef(false);
  // Whether it has finished opening. Until then only what the flight needs is mounted.
  const opened = useRef(!entrance);
  const leaving = useRef(false);
  const mounted = useRef(true);
  const enterFlight = useRef<ReturningFlight | null>(null);
  const closeFlight = useRef<Flight | null>(null);
  const fading = useRef<ReturnType<typeof setTimeout> | null>(null);
  const releaseAway = useRef<(() => void) | null>(null);
  // The sheet and the menu are mounted the first time they are asked for.
  const detailsUsed = useRef(false);
  if (details) detailsUsed.current = true;
  const menuUsed = useRef(false);
  if (menu) menuUsed.current = true;

  const file = view.files[index]!;
  const data = view.source.get(file.id)!;
  /** Notes about a file closed with their cross, by file and words, while the viewer is open. */
  const [closedNotes, setClosedNotes] = useState<ReadonlySet<string>>(() => new Set());
  const isVideo = data.kind === "video";
  const mixed = useMemo(() => view.files.some((entry) => entry.account !== view.files[0]!.account), [view]);
  // The PC lists no size for most videos; their thumbnail has the right shape.
  const known = data.width && data.height ? data.width / data.height : (measured[file.id] ?? (isVideo ? shapeOf(data.id) : undefined));
  const fullOn = full && isVideo;
  // Videos passing by under a scrubbing finger are not loaded: only the one it started from stays.
  const scrubbedFrom = useRef(index);
  if (!scrubbing) scrubbedFrom.current = index;

  // The backdrop's strength, and the bars', as the viewer comes and goes.
  const shown = useSharedValue(entrance ? 0 : 1);
  const arrived = useSharedValue(entrance ? 0 : 1);
  const barsOn = useSharedValue(1);
  const lift = useSharedValue(0);
  /** 1 while the details have the place of the filmstrip and of a player's controls. */
  const underDetails = useSharedValue(0);
  // Dips the pictures out and back in between two slides of a slideshow.
  const slideFade = useSharedValue(1);

  const motion = useViewerGestures({
    count: view.files.length,
    startIndex,
    size,
    aspect: known ?? size.width / size.height,
    video: isVideo,
    onIndex: (next) => {
      if (next !== index) triggerHaptic();
      setIndex(next);
    },
    onTap: () => {
      if (fullOn) {
        setBars((on) => !on);
        setTouched((count) => count + 1);
        return;
      }
      if (details) {
        setDetails(false);
        setTouched((count) => count + 1);
        return;
      }
      setBars((on) => !on);
      setTouched((count) => count + 1);
    },
    onSkip: skip,
    onToggle: () => togglePlay(),
    onDismiss: (velocityX, velocityY) => {
      if (fullOn) {
        leaveFull();
        motion.restore();
      } else if (details) {
        setDetails(false);
        motion.restore();
      } else {
        void close({ x: velocityX, y: velocityY });
      }
    },
    onSwipeUp: () => {
      if (fullOn) return;
      setBars(true);
      setDetails(true);
    },
    onZoomSettled: (scale) => {
      setSharp((on) => scale > SHARP_AT || (on && scale > 1.01));
      setZoomed(scale > 1.01);
      if (scale > 1.05) setBars(false);
    },
  });

  const away = offline || problem?.kind === "unreachable";
  const drive = useDrive();
  const smooth = useSmooth();
  const smoothTrouble = useSmoothTrouble();
  const method = methodOf(smooth.settings);
  const lsfg = smooth.settings.engine === "lsfg";
  const rife = smooth.settings.engine === "rife4";
  const lsfgVersion = smooth.settings.lsfgVersion;
  const shaders = useLsfg(lsfgVersion);
  const pcChoice = ALGORITHM_CHOICES.find((entry) => entry.id === smooth.pcMethod);
  const resume = useRef<Resume | null>(null);
  const copy = copyFor(data);
  // A video plays on from the copy it came on screen with: one kept or saved here meanwhile would start it over.
  const onScreen = `${data.id} ${data.v} ${away}`;
  const heldCopy = useRef<OnScreenCopy | null>(null);
  heldCopy.current = onScreenCopy(heldCopy.current, onScreen, copy, fileGone);
  // A saved copy that wouldn't play, so the PC's file is used instead.
  const [badCopy, setBadCopy] = useState<string | null>(null);
  const shownCopy = isVideo ? heldCopy.current.copy : copy;
  const videoCopy = shownCopy === badCopy ? null : shownCopy;
  const plain = useMemo(
    () => (session && data.kind === "video" ? videoClipOf(session, data, videoCopy, away) : null),
    // `connection` is here to retry a video that failed while the PC was away.
    [session, data, connection, away, videoCopy],
  );
  // Locally cached PC smoothed copy of this video: always preferred by default when smooth is on, unless the user opts
  // in to smooth it again on this phone.
  const cachedCopies = useCachedCopies();
  const [badSmoothed, setBadSmoothed] = useState<string | null>(null);
  const chosenEntry = isVideo ? copyOfFile(cachedCopies, data, smooth.copyWinner) : null;
  // A copy kept by itself, of the side "Which copy wins" passes over, steps aside while the winning side can smooth the
  // video now, so that side's own copy comes to replace it. Decided before it is held, so it never switches mid-play.
  const canNow = whoCanSmooth({ canSmooth, smoothOn: smooth.on, madeOnPc: smooth.pc, away, hasPlain: plain !== null });
  const cachedEntry = stepsAside(chosenEntry, smooth.copyWinner, canNow) ? null : chosenEntry;
  // The same for a smoothed copy cached while the video plays.
  const heldSmoothed = useRef<OnScreenCopy | null>(null);
  heldSmoothed.current = onScreenCopy(heldSmoothed.current, onScreen, cachedEntry?.id ?? null, (id) => !cachedCopies.some((entry) => entry.id === id));
  const shownSmoothed = heldSmoothed.current.copy;
  const cachedId = shownSmoothed !== null && shownSmoothed !== badSmoothed ? shownSmoothed : null;
  const phoneOverride = cachedId !== null && phoneSmoothIds.has(data.id);
  const smoothPlan = resolveVideoSmooth({
    canSmooth,
    smoothOn: smooth.on,
    madeOnPc: smooth.pc,
    away,
    hasPlain: plain !== null,
    cachedId,
    phoneOverride,
  });
  // Only a change to what the phone itself does needs a new player; the PC's videos just change their address.
  const onPhone = smoothPlan.smoothOnPhone;
  const matchingSpeed = onPhone && smooth.settings.matchSpeed;
  const smoothKey = onPhone ? `1 ${smooth.settings.target} ${lsfg ? `lsfg ${shaders.path}` : rife ? `rife ${smooth.settings.rifeDetail}` : method} ${smooth.settings.matchSpeed ? smoothSpeed : 1}` : "0";
  const heldId = smoothPlan.useCached ? cachedId : null;
  const heldClip = useMemo(() => (session && heldId !== null ? savedCopyClip(session, heldId) : null), [session, heldId]);
  const original = heldClip ?? plain;
  const playerRef = useRef<VideoPlayer | null>(null);
  const pc = usePcSmooth({
    session,
    file: data,
    original,
    active: isVideo && smoothPlan.askPc,
    paused: scrubbing,
    mounted: clip?.id === data.id,
    speed: smoothSpeed,
    player: playerRef,
    resume,
  });
  const videoSource = pc ? pc.clip : original;
  const cacheState = useCopyState(pc?.saved ?? cachedId);
  // The PC's saved copy playing now, kept whole on this phone when Settings → Motion says to cache played videos.
  const playedId = isVideo ? (pc?.saved ?? null) : null;
  const played = useMemo(
    () =>
      playedId === null
        ? null
        : { id: playedId, account: data.account, path: offlineRelPath(data.folder, data.filename), version: data.v, madeWith: pcChoice?.label ?? "Smooth motion", bytes: null, addedAt: Date.now() },
    [playedId, data.account, data.folder, data.filename, data.v],
  );
  useKeepPlayed(session, played);
  // Not the last file's or previous smoothKey's player: ViewerVideo releases it synchronously on key/file change.
  const player = clip && videoSource && clip.id === data.id && clip.key === smoothKey ? clip.player : null;
  // The video this phone smooths itself from the original, kept as a smooth copy of its own when Settings → Motion says.
  const liveTarget = isVideo && player && onPhone && !smoothPlan.useCached ? data : null;
  usePhoneSmoothed(session, liveTarget);
  // The PC's listing may have no size for a video; the player knows it once it has loaded.
  const track = player?.videoTrack?.size;
  const shape = known ?? (track ? track.width / track.height : undefined);
  // Kept from the last video that had one, so the screen doesn't turn back and forth while the next one loads.
  const wide = useRef(false);
  if (shape !== undefined) wide.current = shape > 1;
  useFullscreen(fullOn, wide.current);
  // Going in or out of full screen can turn the screen, so a zoom from before would be aimed at the wrong place.
  const wasFull = useRef(fullOn);
  useEffect(() => {
    if (wasFull.current === fullOn) return;
    wasFull.current = fullOn;
    motion.unzoom();
  }, [fullOn]);

  // Before the first render of the page, so it finds its photo on the way instead of asking for it a second time.
  useState(() => {
    if (session) prepare(session, data, copy, away);
  });
  const opening = phase === "opening";
  // The files either side are got ready while this one is looked at: two each way for photos, one for videos, which
  // each need a player. Not during the flight in, which should have the phone to itself.
  useEffect(() => {
    if (!session || scrubbing || opening) return;
    // Furthest first, so the nearest are the last to be pushed out.
    for (const step of [2, -2, -1, 1]) {
      const entry = view.files[index + step];
      const next = entry && view.source.get(entry.id);
      if (!next || (next.kind === "video" && Math.abs(step) > 1)) continue;
      prepare(session, next, copyFor(next), away);
    }
  }, [index, scrubbing, opening, away, session]);
  // A file looked at for a moment counts as opened, which keeps it on the phone when Settings say so. Swiping past
  // doesn't.
  useEffect(() => {
    if (opening || scrubbing) return;
    const timer = setTimeout(() => keepOpened(data), KEEP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [data.id, opening, scrubbing]);
  // So a photo the strip stopped on is there already when the finger lifts.
  useEffect(() => {
    if (!session || !scrubbing || isVideo) return;
    const rest = setTimeout(() => prepare(session, data, copy, away), REST_MS);
    return () => clearTimeout(rest);
  }, [index, scrubbing, away, session]);

  function leaveFull() {
    setFull(false);
    setBars(true);
  }

  useEffect(() => {
    if (full && !isVideo) leaveFull();
  }, [full, isVideo]);
  // A playing video's controls leave by themselves, but not while a menu, the details, the speeds or the filmstrip are in
  // use. A photo's stay until it is tapped: nothing goes on under them that they would be in the way of.
  useEffect(() => {
    if (!isVideo || !bars || menu || speeds || details || scrubbing) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hideAfterMs = fullOn ? 2000 : 3000;
    const wait = () => {
      clearTimeout(timer);
      if (!player?.playing) return;
      timer = setTimeout(() => {
        if (player.playing) setBars(false);
      }, hideAfterMs);
    };
    wait();
    const started = player?.addListener("playingChange", wait);
    return () => {
      clearTimeout(timer);
      started?.remove();
    };
  }, [bars, menu, speeds, details, scrubbing, touched, player, isVideo, fullOn, index]);

  playerRef.current = player;
  const videoSourceRef = useRef<VideoClip | null>(null);
  videoSourceRef.current = videoSource;

  useEffect(() => {
    if (speed === smoothSpeed) return;
    const timer = setTimeout(() => {
      if (matchingSpeed && playerRef.current && videoSourceRef.current) {
        resume.current = { uri: videoSourceRef.current.uri, at: playerRef.current.currentTime, playing: playerRef.current.playing };
      }
      setSmoothSpeed(speed);
      if (matchingSpeed) videoPlayers.drain();
      setSmoothSpeedState(speed);
    }, SPEED_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [speed, smoothSpeed, matchingSpeed]);

  useEffect(
    () => () => {
      setSmoothSpeed(DEFAULT_SPEED);
      releaseViewerMedia();
    },
    [],
  );

  /** The one menu, from the header's button or, in full screen, the bar's. */
  function openMenu(button?: ViewInstance | null) {
    if (button) rememberAnchor(button);
    else rememberAnchor(null, more);
    setMenuView("main");
    setMenu(true);
  }

  function changeSmooth(next: Parameters<typeof setSmooth>[0]) {
    // Whatever plays next picks up from here. Where the PC changes the address itself, it says so again.
    const nextPlan = resolveVideoSmooth({
      canSmooth,
      smoothOn: next.on ?? smooth.on,
      madeOnPc: next.pc ?? smooth.pc,
      away,
      hasPlain: plain !== null,
      cachedId,
      phoneOverride,
    });
    const nextClip = nextPlan.useCached && session && cachedId ? savedCopyClip(session, cachedId) : (plain ?? original);
    if (player && nextClip) resume.current = { uri: nextClip.uri, at: (pc?.timeline?.offset ?? 0) + player.currentTime, playing: player.playing };
    setSmoothSpeed(speed);
    setSmoothSpeedState(speed);
    setSmooth(next);
    videoPlayers.drain();
  }

  function togglePhoneOverride() {
    if (cachedId === null) return;
    const nextOverride = !phoneOverride;
    const nextPlan = resolveVideoSmooth({
      canSmooth,
      smoothOn: true,
      madeOnPc: smooth.pc,
      away,
      hasPlain: plain !== null,
      cachedId,
      phoneOverride: nextOverride,
    });
    const nextClip = nextPlan.useCached && session ? savedCopyClip(session, cachedId) : (plain ?? original);
    if (player && nextClip) resume.current = { uri: nextClip.uri, at: (pc?.timeline?.offset ?? 0) + player.currentTime, playing: player.playing };
    setPhoneSmoothIds((current) => {
      const next = new Set(current);
      if (nextOverride) next.add(data.id);
      else next.delete(data.id);
      return next;
    });
    if (!smooth.on) setSmooth({ on: true });
    videoPlayers.drain();
  }

  const choose = afterClosing(() => setMenu(false));

  function togglePlay() {
    if (player?.playing) player.pause();
    else player?.play();
  }

  function skip(direction: -1 | 1) {
    if (!player) return;
    triggerHaptic();
    const line = pc?.timeline;
    if (line) line.seek((line.seeking ?? line.offset + player.currentTime) + direction * SKIP_SECONDS);
    else player.seekBy(direction * SKIP_SECONDS);
    setFlash((previous) => {
      const again = previous && previous.direction === direction && Date.now() - previous.id < 800;
      return { id: Date.now(), direction, seconds: (again ? previous.seconds : 0) + SKIP_SECONDS };
    });
  }
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    barsOn.value = withTiming(bars ? 1 : 0, BARS);
  }, [bars, barsOn]);
  // The file makes room with the sheet's own movement, and without the viewer being drawn again in the middle of it.
  const liftOver = useCallback(
    (height: number) => {
      const room = Math.round(Math.max(0, height - toolbarHeight - FILMSTRIP_HEIGHT) / 2);
      lift.value = height > 0 ? withSpring(-room, material ? M3.rise : SPRING.sheet) : withTiming(0, SHEET_EXIT);
    },
    [lift, toolbarHeight, material],
  );
  useReadAhead(file, bars && !scrubbing && !away);
  const closeDetails = useCallback(() => setDetails(false), []);
  useEffect(() => {
    underDetails.value = withTiming(details ? 1 : 0, details ? FAST : BASE);
  }, [details, underDetails]);
  useEffect(() => {
    setSharp(false);
    setFlash(null);
  }, [index]);
  useEffect(() => {
    if (!scrubbing) onLook?.(file);
  }, [file, scrubbing, onLook]);

  // If a video's duration was missing from an older PC or Drive listing, record it as soon as the player or PC stream knows it.
  useEffect(() => {
    if (data.kind !== "video" || data.duration !== undefined) return;
    const timelineLength = pc?.timeline?.length;
    if (timelineLength && timelineLength > 0) {
      noteVideoDuration(data, timelineLength);
      return;
    }
    if (!player) return;
    const capture = () => {
      if (player.duration > 0) noteVideoDuration(data, player.duration);
    };
    capture();
    const watching = player.addListener("statusChange", ({ status }) => {
      if (status === "readyToPlay") capture();
    });
    const loading = player.addListener("sourceLoad", ({ duration }) => {
      if (duration > 0) noteVideoDuration(data, duration);
    });
    return () => {
      watching.remove();
      loading.remove();
    };
  }, [data, player, pc?.timeline?.length, noteVideoDuration]);
  // Worklets take these out of `motion`: the whole object holds the gesture, which can't go to the UI thread.
  const { dragX, dragY, pulled } = motion;

  /** The viewer hides at most one tile, so taking the next one gives the last one back. */
  function claimAway(key: string | null) {
    releaseAway.current?.();
    releaseAway.current = key === null ? null : holdAway(key);
  }

  // Whatever is still on its way when the viewer goes must not touch the grid again.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      enterFlight.current?.cancel();
      closeFlight.current?.cancel();
      if (fading.current) clearTimeout(fading.current);
      claimAway(null);
    };
  }, []);

  // The copy that flew in goes only once the page under it is showing, so no frame has neither.
  useLayoutEffect(() => {
    if (phase !== "open") return;
    enterFlight.current?.end(false);
    enterFlight.current = null;
  }, [phase]);

  // The tile of the file on screen stays empty, as if the picture had come out of it.
  useEffect(() => {
    if (phase !== "open" || scrubbing) return;
    let current = true;
    const take = (found: HeroSpot | null) => {
      if (current && mounted.current && !leaving.current) claimAway(found?.key ?? null);
    };
    const found = hero?.findSync(file.id);
    if (found !== undefined) take(found);
    else void hero?.find(file.id, false).then(take);
    return () => {
      current = false;
    };
  }, [file.id, phase, scrubbing]);

  // Light over the black while the viewer is up; the screens underneath take it back as it starts to leave.
  useEffect(() => {
    setStatusBarStyle(phase === "closing" ? "auto" : "light");
  }, [phase]);
  useEffect(() => () => setStatusBarStyle("auto"), []);

  /** What flies: the photo itself if it is decoded already, over the thumbnail the tile is showing. */
  function flyer(session: Session) {
    const thumb = thumbOf(data, session, thumbs, away);
    const picture = isVideo ? null : readyPicture(session, data);
    // A file of unknown size flies as a square; waiting to learn its shape would hold up the opening.
    return { source: picture ?? thumb, placeholder: thumb, shape: known ?? (picture ? picture.width / picture.height : 1) };
  }

  /** The picture grows out of its tile while the black fades in behind it; the bars follow a moment later. */
  function enter(box: Rect) {
    const start = (found: HeroSpot | null) => {
      if (!mounted.current || leaving.current) return;
      shown.value = withTiming(1, BASE);
      arrived.value = withDelay(60, withTiming(1, BARS));
      requestAnimationFrame(() => requestAnimationFrame(() => mounted.current && setStripped(true)));
      if (!found || !session) {
        opened.current = true;
        setPhase("open");
        return;
      }
      claimAway(found.key);
      const { source, placeholder, shape } = flyer(session);
      const flight = fly({ source, placeholder, from: found.rect, to: containRect(box, shape), spring: "open" });
      enterFlight.current = flight;
      void flight.landed.then(() => {
        if (!mounted.current || leaving.current) return;
        opened.current = true;
        setPhase("open");
      });
    };
    const found = hero?.findSync(file.id);
    if (found !== undefined) start(found);
    else if (hero) void hero.find(file.id, false).then(start);
    else start(null);
  }

  function fadeOut(timing: typeof BASE | typeof FAST) {
    claimAway(null);
    setPhase("closing");
    shown.value = withTiming(0, timing);
    fading.current = setTimeout(onClose, timing.duration);
  }

  /** The picture flies back into its tile from wherever the finger left it, and as fast as it left the finger. */
  async function close(thrown = { x: 0, y: 0 }) {
    if (leaving.current || !mounted.current) return;
    leaving.current = true;
    setMenu(false);
    setDetails(false);
    player?.pause();
    arrived.value = withTiming(0, FAST);
    // Closed while still opening: the picture in the air turns round.
    if (!opened.current) {
      const flight = enterFlight.current;
      if (!flight) {
        fadeOut(FAST);
        return;
      }
      setPhase("closing");
      shown.value = withTiming(0, BASE);
      const stop = whileLanding(flight.cancel);
      await Promise.race([flight.turnBack(), flight.landed.then(() => new Promise(() => {}))]);
      stop();
      if (!mounted.current) return;
      enterFlight.current = null;
      claimAway(null);
      flight.end(false);
      onClose();
      return;
    }
    const box = stageBox.current;
    // A tile in full view is flown to in this same tick. Only one that has to be scrolled to is waited for.
    const found = box ? (hero?.findSync(file.id, true) ?? (await hero?.find(file.id, true)) ?? null) : null;
    if (!mounted.current) return;
    if (!box || !found || !session) {
      fadeOut(BASE);
      return;
    }
    const { source, placeholder, shape } = flyer(session);
    const picture = containRect(box, shape);
    const scale = motion.scale.value * (1 - motion.pulled.value * DISMISS_SHRINK);
    const from = {
      left: picture.left + (picture.width * (1 - scale)) / 2 + motion.x.value + motion.dragX.value,
      top: picture.top + (picture.height * (1 - scale)) / 2 + motion.y.value + motion.dragY.value,
      width: picture.width * scale,
      height: picture.height * scale,
    };
    // What is dimmed now is where the fade starts from.
    shown.value = shown.value * (1 - motion.pulled.value * 0.9);
    motion.pulled.value = 0;
    claimAway(found.key);
    const flight = fly({ source, placeholder, from, to: found.rect, spring: "close", velocity: speedAlong(from, found.rect, thrown.x, thrown.y) });
    closeFlight.current = flight;
    // The grid takes touches from here on. If one moves it, the tile gets its picture back there and then.
    const stop = whileLanding(() => {
      flight.cancel();
      claimAway(null);
    });
    setPhase("closing");
    shown.value = withTiming(0, BASE);
    await flight.landed;
    stop();
    if (!mounted.current) return;
    closeFlight.current = null;
    // The tile shows again in the frame the copy goes, so neither a double nor a gap is ever seen.
    claimAway(null);
    flight.end(false);
    onClose();
  }

  useBackLayer(phase !== "closing", () => (fullOn ? leaveFull() : void close()));

  const backdrop = useAnimatedStyle(() => ({ opacity: shown.value * (1 - pulled.value * 0.9) }));
  const fromTop = useAnimatedStyle(() => {
    const on = arrived.value * barsOn.value;
    return { opacity: on * (1 - Math.min(1, pulled.value * 8)), transform: [{ translateY: -8 * (1 - on) }] };
  });
  const fromBottom = useAnimatedStyle(() => {
    const on = arrived.value * barsOn.value;
    return { opacity: on * (1 - Math.min(1, pulled.value * 8)), transform: [{ translateY: 8 * (1 - on) }] };
  });
  // The details lie under the bottom controls. All but the toolbar make way, and stay mounted: a player's controls made anew as the sheet leaves cost it frames.
  const makesWay = useAnimatedStyle(() => ({ opacity: 1 - underDetails.value }));
  // A file dragged away, or lifted over its details, takes the stage along, so the stage can always clip.
  const staged = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }, { translateY: dragY.value + lift.value }, { scale: 1 - pulled.value * DISMISS_SHRINK }],
  }));

  // The same function for as long as the viewer lives, or the strip draws itself again with every change here.
  const picking = useRef((_next: number) => {});
  picking.current = (next) => {
    motion.show(next);
    setIndex(next);
  };
  const pick = useCallback((next: number) => picking.current(next), []);

  // As on the PC, a slideshow waits on a video (until it has played), a zoomed picture and anything open over the
  // stage, and goes round.
  const count = view.files.length;
  const slidePaused = !slideshow || isVideo || zoomed || details || menu || scrubbing || phase !== "open" || count <= 1;
  useEffect(() => {
    if (slidePaused) return;
    let swap: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      slideFade.value = withTiming(0, { duration: SLIDE_FADE_MS });
      swap = setTimeout(() => {
        pick((index + 1) % count);
        slideFade.value = withTiming(1, { duration: SLIDE_FADE_MS });
      }, SLIDE_FADE_MS);
    }, SLIDESHOW_INTERVAL_MS);
    return () => {
      clearTimeout(timer);
      if (swap) clearTimeout(swap);
      slideFade.value = withTiming(1, { duration: SLIDE_FADE_MS });
    };
  }, [slidePaused, index, count, pick, slideFade]);
  const slideStyle = useAnimatedStyle(() => ({ opacity: slideFade.value }));

  if (!session) return null;
  const title = viewerTitle(file);
  // In Favorites the date alone doesn't say whose it is.
  const subtitle = mixed ? `${file.account}, ${title.sub}` : title.sub;
  // The one on screen is there from the first frame, hidden, so its file loads while the picture is in the air.
  const pages = (opened.current && !scrubbing ? [index - 1, index, index + 1] : [index]).filter((page) => page >= 0 && page < view.files.length);
  const kept = keptBy(data);
  const favorite = listing?.accounts.find((account) => account.folder === file.account)?.favorites?.includes(file.postKey) ?? false;
  let note: string | null = null;
  if (away && heldId === null && !isWholeHere(data)) {
    // Offline, what is saved here is all there is, and the screens under the viewer say so.
    if (isVideo ? shownCopy : copy) note = offline ? null : "Can't reach your PC. Showing the copy saved here.";
    // A video shows its own loading and says itself when it can't be played.
    else if (driveCopyOf(file.id)) {
      if (!isVideo && lost.connection === connection && lost.ids.has(file.id)) note = "This photo couldn't be loaded from Google Drive. Check this phone's internet connection.";
      else if (!isVideo && !loaded.has(file.id)) note = "Loading from Google Drive…";
    }
    else if (isVideo || !loaded.has(file.id)) {
      const wait = offline ? null : driveWaitWords(drive);
      note = wait ?? (isVideo ? "This video isn't saved on this phone. It plays when your PC can be reached." : "This photo isn't saved on this phone. It shows in full when your PC can be reached.");
    }
  }
  // The PC's progress goes with the bars, so it isn't over the picture while the video is watched.
  const blocked = actions.blockedFor([data]);
  // A note about the file stays while it holds, so it can be closed; the result of an action leaves by itself.
  const methodName = lsfg ? LSFG_LABELS[lsfgVersion] : rife ? ENGINE_LABELS.rife4 : (ALGORITHMS.find((entry) => entry.value === method)?.label ?? "Smooth motion");
  const phoneNote = isVideo && onPhone ? smoothTroubleLine(smoothTrouble, smooth.settings.engine, methodName) : null;
  const fileNote = actions.message ? null : (note ?? (bars ? (pc?.note ?? phoneNote) : null));
  const noteKey = fileNote === null ? null : `${file.id}|${fileNote}`;
  const shownNote = noteKey !== null && !closedNotes.has(noteKey) ? fileNote : null;
  const message = actions.message?.text ?? shownNote;
  const undo = actions.message?.action ?? null;
  const closeNote = shownNote !== null && noteKey !== null ? () => setClosedNotes((closed) => new Set(closed).add(noteKey)) : null;

  /** The PC's saved smoothed copy while it is available or playing, as on the PC, where Download then asks which file. */
  const smoothed = pc?.saved ?? cachedId;
  const saveSmoothed = () => {
    if (smoothed) void actions.saveSmoothed(data, smoothed);
  };
  const cacheOrNot = () => {
    if (!smoothed) return;
    const copy = { id: smoothed, account: data.account, path: offlineRelPath(data.folder, data.filename), version: data.v, madeWith: pcChoice?.label ?? "Smooth motion", bytes: null, addedAt: Date.now() };
    toggleCached(session, copy, actions.say);
  };
  const download = {
    label: "Download",
    off: actions.busy,
    blocked: heldId === null ? blocked.transfer : null,
    icon: <SaveIcon color={ON_STAGE} />,
    onPress: () => {
      if (smoothed === null) return void actions.save([data]);
      rememberAnchor(null, more);
      setMenuView("download");
      setMenu(true);
    },
  };
  const star = {
    label: "Favorite",
    pressed: favorite,
    blocked: blocked.favorite,
    icon: (
      <Pop on={favorite}>
        <StarIcon color={ON_STAGE} filled={favorite} />
      </Pop>
    ),
    onPress: () => {
      triggerHaptic();
      void actions.favorite(file.account, [file.postKey], !favorite);
    },
  };
  const info = {
    label: "Details",
    pressed: details,
    icon: <InfoIcon color={ON_STAGE} />,
    onPress: () => setDetails((on) => !on),
  };
  const trash = onDeleted
    ? {
        label: "Delete",
        off: actions.busy,
        blocked: blocked.remove,
        icon: <TrashIcon color={ON_STAGE} />,
        onPress: () => {
          // As on the PC, a delete ends the slideshow, so the next slide can't take its place under the question.
          setSlideshow(false);
          actions.remove(file.account, [data], (ids) => onDeleted(index, ids));
        },
      }
    : null;
  const groups = [[download], [star, info], trash ? [trash] : []];
  const showingPhoneMethods = !smooth.pc || smoothPlan.smoothOnPhone;
  const madeOnHint = smooth.pc
    ? smoothPlan.fallbackToPhone
      ? "This phone (PC away)"
      : "Your PC"
    : "This phone";
  const methods = !showingPhoneMethods
    ? ALGORITHM_CHOICES.map((entry) => ({
        key: entry.id,
        label: entry.label,
        hint: entry.hint,
        checked: smooth.pcMethod === entry.id,
        run: () => changeSmooth({ on: true, pcMethod: entry.id }),
      }))
    : [
        ...ALGORITHMS.map((entry) => ({
          key: String(entry.value),
          label: entry.label,
          hint: entry.hint,
          checked: smooth.settings.engine === "svpflow" && method === entry.value,
          run: () => changeSmooth({ on: true, settings: withMethod({ ...smooth.settings, engine: "svpflow" }, entry.value) }),
        })),
        ...LSFG_VERSIONS.map((version) => {
          const checked = lsfg && lsfgVersion === version;
          return {
            key: `lsfg ${version}`,
            label: LSFG_LABELS[version],
            hint: checked && !shaders.path ? (shaders.fetching ? "Getting it ready on your PC…" : (shaders.error ?? LSFG_WAITS)) : `From your copy of Lossless Scaling. ${LSFG_HINTS[version]}`,
            checked,
            run: () => {
              changeSmooth({ on: true, settings: { ...smooth.settings, engine: "lsfg", lsfgVersion: version } });
              void syncLsfg(session, version).then(() => videoPlayers.drain());
            },
          };
        }),
        // Asked only once the list is open: it loads the library.
        ...(rife || (menuView === "method" && hasRife())
          ? [{ key: "rife4", label: ENGINE_LABELS.rife4, hint: RIFE_PHONE_HINT, checked: rife, run: () => changeSmooth({ on: true, settings: withAlgorithm(smooth.settings, "rife4") }) }]
          : []),
      ];

  return (
    <View accessibilityViewIsModal style={StyleSheet.absoluteFill} pointerEvents={phase === "closing" ? "none" : "auto"}>
      {/* All that the viewer's glass shows: the file, the black round it and the details, and never the grid underneath. */}
      <Backdrop active={glass && !solid} style={StyleSheet.absoluteFill}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: STAGE }, backdrop]} />
        {/* Full-bleed media stage: always 100% of the viewport so split-screen / pop-out never crushes media. */}
        <Animated.View
          collapsable={false}
          style={[StyleSheet.absoluteFill, styles.clip, staged]}
          onLayout={(event) => {
            // The viewer covers the window from its corner, so this is already where the stage is in the window.
            const { x, y, width, height } = event.nativeEvent.layout;
            stageBox.current = { left: x, top: y, width, height };
            setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
            if (entrance && !entered.current) {
              entered.current = true;
              enter(stageBox.current);
            }
          }}
        >
          <GestureDetector gesture={motion.gesture}>
            <Animated.View style={[StyleSheet.absoluteFill, slideStyle]} collapsable={false}>
              <View style={[StyleSheet.absoluteFill, phase !== "open" && styles.hidden]}>
                {pages.map((page) => {
                  const entry = view.files[page]!;
                  const source = view.source.get(entry.id)!;
                  return (
                    <Page key={entry.id} page={page} motion={motion} width={size.width}>
                      <PageContent
                        session={session}
                        file={entry}
                        data={source}
                        thumb={thumbOf(source, session, thumbs, away)}
                        connection={connection}
                        away={away}
                        copy={copyFor(source)}
                        preview={scrubbing}
                        sharp={sharp && page === index}
                        onLoaded={(aspect) => {
                          if (aspect) setMeasured((current) => (current[entry.id] ? current : { ...current, [entry.id]: aspect }));
                          setLoaded((current) => (current.has(entry.id) ? current : new Set(current).add(entry.id)));
                        }}
                        onFailed={() => {
                          // The PC may be gone before anything else has noticed.
                          if (!away) void refresh();
                          else setLost((current) => ({ connection, ids: new Set(current.connection === connection ? current.ids : []).add(entry.id) }));
                        }}
                      />
                      {/* From the first frame, under the flying thumbnail, so it is loading while that is in the air. */}
                      {page === index && videoSource && (!scrubbing || index === scrubbedFrom.current) ? (
                        <ViewerVideo
                          key={smoothKey}
                          source={videoSource}
                          phoneSmooth={smoothPlan.smoothOnPhone}
                          resume={resume}
                          onBroken={pc && videoSource.uri !== original?.uri ? pc.fail : heldId !== null ? () => setBadSmoothed(heldId) : videoCopy ? () => setBadCopy(videoCopy) : undefined}
                          autoplay={prefs.videoAutoplay}
                          muted={prefs.videoMuted}
                          loop={loop && !pc?.timeline}
                          // A stream would be asked of the PC again from where it began, so looping goes back to the start.
                          onEnd={
                            loop && pc?.timeline
                              ? () => pc.timeline?.seek(0, true)
                              : // A slideshow waits on a video until it has played, then goes on.
                                slideshow && !loop && count > 1 && !details && !menu
                                ? () => pick((index + 1) % count)
                                : undefined
                          }
                          speed={speed}
                          onPlayer={(made) => setClip(made && { id: entry.id, key: smoothKey, player: made })}
                        />
                      ) : null}
                    </Page>
                  );
                })}
              </View>
            </Animated.View>
          </GestureDetector>
        </Animated.View>
        {detailsUsed.current ? (
          // From the screen's own edge and under the toolbar, so that it leaves the screen as it goes and never lies over the buttons.
          <View style={[styles.details, { height: window.height * 0.75 + toolbarHeight }]} pointerEvents="box-none">
            <Sheet inline onStage scrim={false} foot={toolbarHeight} open={details} onClose={closeDetails} onHeight={liftOver}>
              <ViewerDetails file={file} open={details} size={data.width && data.height ? { width: data.width, height: data.height } : null} />
            </Sheet>
          </View>
        ) : null}
      </Backdrop>
      <Animated.View style={[StyleSheet.absoluteFill, staged]} pointerEvents="none">
        {player ? <Buffering key={`${data.id} ${smoothKey}`} player={player} seeking={pc?.timeline?.seeking != null} /> : null}
        <SkipFlash flash={flash} />
      </Animated.View>
      <View style={styles.fill} pointerEvents="box-none">
        {message ? (
          <StageNote
            // Above whichever bottom chrome is visible right now.
            style={{ bottom: bars ? Math.max(bottomChromeHeight + 8, insets.bottom + 8) : insets.bottom + 12 }}
            touchable={Boolean(undo || closeNote)}
          >
            <Text accessibilityRole={actions.message ? "alert" : undefined} style={[type.small, styles.messageText, (undo || closeNote) && styles.messageTextWithAction]}>
              {message}
            </Text>
            {undo ? (
              <Pressable accessibilityRole="button" onPress={undo.onPress} hitSlop={8} style={styles.messageAction}>
                <Text style={[type.small, styles.messageActionText]}>{undo.label}</Text>
              </Pressable>
            ) : null}
            {closeNote ? <CloseButton onPress={closeNote} color={ON_STAGE} /> : null}
          </StageNote>
        ) : null}
        {/* Floating top header overlay (Apple Photos style) across Classic, Material, and Liquid Glass. */}
        <Animated.View
          style={[
            styles.header,
            styles.headerOverlay,
            styles.catchTouch,
            compact && styles.headerCompact,
            { paddingTop: insets.top, paddingLeft: Math.max(4, insets.left), paddingRight: Math.max(4, insets.right) },
            fullOn && styles.gone,
            fromTop,
          ]}
          pointerEvents={bars ? "auto" : "none"}
          onTouchStart={() => setTouched((count) => count + 1)}
        >
          {!glass ? (
            <LinearGradient colors={[OVER_VIDEO, "rgba(0,0,0,0)"]} style={styles.topScrim} pointerEvents="none" />
          ) : null}
          <StageRound label="Close" onPress={() => void close()}>
            {material ? <ArrowBackIcon color={ON_STAGE} /> : <BackIcon color={ON_STAGE} />}
          </StageRound>
          <View style={[styles.titles, material && styles.titlesAtStart]} accessibilityLiveRegion="polite">
            <StageTitle>
              <Text numberOfLines={1} style={[type.body, styles.day]}>
                {title.day}
              </Text>
              <Text numberOfLines={1} style={[type.small, styles.sub]}>
                {subtitle}
              </Text>
            </StageTitle>
          </View>
          <MenuAnchor body={more}>
            <HoldMenu onOpen={() => openMenu()}>
              <StageRound label="More options" onPress={() => openMenu()}>
                <MoreIcon color={ON_STAGE} strokeWidth={3} />
              </StageRound>
            </HoldMenu>
          </MenuAnchor>
        </Animated.View>

        {/* Floating bottom chrome overlay: video controls, filmstrip (hidden in compact viewports), and toolbar. */}
        <Animated.View
          style={[
            styles.bottomOverlay,
            glass ? styles.overVideoClear : null,
            { paddingLeft: insets.left, paddingRight: insets.right },
            fromBottom,
          ]}
          pointerEvents={bars ? "box-none" : "none"}
          onTouchStart={() => setTouched((count) => count + 1)}
          onLayout={(event) => setBottomChromeHeight(event.nativeEvent.layout.height)}
        >
          {!glass ? (
            <Animated.View style={[styles.bottomScrim, makesWay]} pointerEvents="none">
              <LinearGradient colors={["rgba(0,0,0,0)", OVER_VIDEO]} style={styles.fill} />
            </Animated.View>
          ) : null}

          {videoSource || pc ? (
            <Animated.View style={[styles.videoControls, styles.catchTouch, fullOn && { paddingBottom: insets.bottom }, makesWay]} pointerEvents={bars && !details ? "auto" : "none"}>
              {player ? (
                <VideoControls
                  key={data.id}
                  player={player}
                  duration={data.duration}
                  timeline={pc?.timeline ?? null}
                  muted={prefs.videoMuted}
                  speed={speed}
                  smooth={canSmooth ? smooth.on : null}
                  onSmooth={() => changeSmooth({ on: !smooth.on })}
                  onMuted={(videoMuted) => setVideoPrefs({ videoMuted })}
                  onSpeed={setSpeed}
                  onSkip={skip}
                  full={fullOn}
                  onMore={openMenu}
                  onPanel={setSpeeds}
                  onFullscreen={() => {
                    if (fullOn) return leaveFull();
                    setDetails(false);
                    setBars(true);
                    setFull(true);
                  }}
                />
              ) : null}
            </Animated.View>
          ) : null}

          <Animated.View style={[styles.filmstrip, styles.catchTouch, (fullOn || compact) && styles.aside, makesWay]} pointerEvents={bars && !compact && !details ? "auto" : "none"}>
            {stripped && !compact ? (
              <Filmstrip view={view} index={index} onScrub={setScrubbing} onPick={pick} />
            ) : null}
          </Animated.View>
          <View
            accessibilityRole="toolbar"
            style={[styles.toolbar, styles.catchTouch, { paddingBottom: Math.max(compact ? 8 : 16, insets.bottom) }, fullOn && styles.aside]}
            pointerEvents={bars ? "auto" : "none"}
            onLayout={(event) => setToolbarHeight(event.nativeEvent.layout.height)}
          >
            <StageToolbar>
              {groups.map((group, at) => (
                <Group key={at}>
                  {group.map((tool) => (
                    <Tool key={tool.label} {...tool} onBlocked={(why) => actions.say(why, true)} />
                  ))}
                </Group>
              ))}
            </StageToolbar>
          </View>
        </Animated.View>
      </View>

      {menuUsed.current ? (
        <Menu onStage open={menu} onClose={() => setMenu(false)} page={{ name: menuView, first: MENU_ORDER.indexOf(menuView) < MENU_ORDER.indexOf(menuBefore.current) }}>
          {menuView === "download" ? (
            <>
              <SheetHeading>Download</SheetHeading>
              <SheetRow label="Smoothed video" icon={SmoothIcon} disabled={actions.busy} onPress={choose(saveSmoothed)} />
              <SheetRow label="Original video" icon={SaveIcon} disabled={actions.busy || Boolean(blocked.transfer)} hint={blocked.transfer} onPress={choose(() => void actions.save([data]))} />
            </>
          ) : menuView === "madeOn" ? (
            <>
              <SheetRow label="Back" icon={BackIcon} onPress={() => setMenuView("main")} />
              <SheetHeading>Made on</SheetHeading>
              <SheetRow
                label="This phone"
                hint="Works anywhere. Uses its battery."
                icon={PhoneIcon}
                checked={!smooth.pc}
                onPress={choose(() => changeSmooth({ on: true, pc: false }))}
              />
              <SheetRow
                label="Your PC"
                hint="With the PC's settings. This phone does it while away."
                icon={MonitorIcon}
                checked={smooth.pc}
                onPress={choose(() => changeSmooth({ on: true, pc: true }))}
              />
            </>
          ) : menuView === "rate" ? (
            <>
              <SheetRow label="Back" icon={BackIcon} onPress={() => setMenuView("main")} />
              <SheetHeading>Frame rate</SheetHeading>
              {INTERPOLATION_TARGETS.map((target) => (
                <SheetRow
                  key={target}
                  label={TARGET_LABELS[target]}
                  hint={target === "screen" ? screenRateLine() : undefined}
                  checked={smooth.settings.target === target}
                  onPress={choose(() => changeSmooth({ on: true, settings: { ...smooth.settings, target } }))}
                />
              ))}
            </>
          ) : menuView === "method" ? (
            <>
              <SheetRow label="Back" icon={BackIcon} onPress={() => setMenuView("main")} />
              <SheetHeading>{showingPhoneMethods ? "Method" : "Algorithm"}</SheetHeading>
              {methods.map(({ key, run, ...row }) => (
                <SheetRow key={key} {...row} onPress={choose(run)} />
              ))}
            </>
          ) : (
            <>
              <SheetRow
                label="Share"
                icon={SendIcon}
                disabled={actions.busy || Boolean(blocked.transfer)}
                hint={blocked.transfer}
                onPress={choose(() => void actions.share(data))}
              />
              {phoneCopyOf(data.id) ? null : (
                <SheetRow
                  label="Keep on this phone"
                  icon={KeepIcon}
                  checked={data.id in prefs.keep.pinned || kept !== null}
                  // Not kept a second time; one kept by hand before it was a favorite can still be let go of.
                  disabled={kept !== null && !(data.id in prefs.keep.pinned)}
                  hint={kept !== null && !(data.id in prefs.keep.pinned) ? KEPT_BY[kept] : "Saved here to open without the PC."}
                  onPress={choose(() => (data.id in prefs.keep.pinned ? pinFiles([data], false) : askKeep({ files: [data], say: actions.say })))}
                />
              )}
              {phoneCopyOf(data.id) ? null : (
                <SheetRow
                  label="More like this"
                  icon={PhotoIcon}
                  onPress={choose(() => {
                    // It covers every screen, the new one too.
                    onClose();
                    openScreen({ pathname: "/similar", params: { account: data.account, path: offlineRelPath(data.folder, data.filename) } });
                  })}
                />
              )}
              {view.files.length > 1 ? (
                <SheetRow
                  label={slideshow ? "Stop slideshow" : "Slideshow"}
                  icon={slideshow ? HaltIcon : ResumeIcon}
                  onPress={choose(() => {
                    // The bars go while the slides run; a tap brings them back.
                    if (!slideshow) setBars(false);
                    setSlideshow((on) => !on);
                  })}
                />
              ) : null}
              {isVideo ? (
                <>
                  <SheetHeading>Video</SheetHeading>
                  <SheetRow label="Loop" icon={LoopIcon} checked={loop} onPress={choose(() => setLoop((on) => !on))} />
                  {canSmooth ? (
                    <>
                      <SheetRow label="Smooth motion" icon={SmoothIcon} checked={smooth.on} onPress={choose(() => changeSmooth({ on: !smooth.on }))} />
                      <SheetRow
                        label="Made on"
                        hint={madeOnHint}
                        icon={smooth.pc && !smoothPlan.fallbackToPhone ? MonitorIcon : PhoneIcon}
                        onPress={() => setMenuView("madeOn")}
                      />
                      {cachedId !== null && smooth.on ? (
                        <SheetRow
                          label="Smooth on this phone"
                          hint={phoneOverride ? "Smoothing on this phone instead of the cached copy." : "Using cached copy by default."}
                          icon={PhoneIcon}
                          checked={phoneOverride}
                          onPress={choose(togglePhoneOverride)}
                        />
                      ) : null}
                      <SheetRow
                        label={showingPhoneMethods ? "Method" : "Algorithm"}
                        hint={showingPhoneMethods ? methodName : pcChoice?.label}
                        icon={TuneIcon}
                        onPress={() => setMenuView("method")}
                      />
                      <SheetRow
                        label="Frame rate"
                        hint={heldId === null ? TARGET_LABELS[smooth.settings.target] : "The cached copy keeps the rate it was made at."}
                        icon={RateIcon}
                        onPress={() => setMenuView("rate")}
                      />
                    </>
                  ) : null}
                  <SheetRow
                    label="Autoplay"
                    icon={AutoplayIcon}
                    checked={prefs.videoAutoplay}
                    onPress={choose(() => setVideoPrefs({ videoAutoplay: !prefs.videoAutoplay }))}
                  />
                  {smoothed ? (
                    <>
                      <SheetHeading>Smoothed video</SheetHeading>
                      {smoothedRows({ state: cacheState, busy: actions.busy, onCache: choose(cacheOrNot), onSave: choose(saveSmoothed) })}
                    </>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </Menu>
      ) : null}
    </View>
  );
}

/**
 * Holds a player only as long as a video's page is on screen. It comes from the pool, so a video the finger has just
 * gone down on is already loading. Until its first frame the surface is clear and the thumbnail under it shows.
 */
function ViewerVideo({
  source,
  phoneSmooth,
  autoplay,
  muted,
  loop,
  speed,
  onPlayer,
  onBroken,
  onEnd,
  resume,
}: {
  source: VideoClip;
  phoneSmooth: boolean;
  resume: { current: Resume | null };
  autoplay: boolean;
  muted: boolean;
  loop: boolean;
  speed: number;
  onPlayer: (player: VideoPlayer | null) => void;
  /** Given when there is something else to try if this source won't play. */
  onBroken?: () => void;
  onEnd?: () => void;
}) {
  const [player, setPlayer] = useState<VideoPlayer | null>(null);
  const loaded = useRef(source.uri);
  /** Where the source being loaded is to go on from. */
  const from = useRef<Resume | null>(null);
  const broken = useRef(onBroken);
  broken.current = onBroken;
  const ended = useRef(onEnd);
  ended.current = onEnd;
  useLayoutEffect(() => {
    const taken = videoPlayers.take(source, phoneSmooth);
    if (phoneSmooth) setSmoothActive(taken, true);
    // Loaded ahead of time and failed then: worth one more go now that someone wants it.
    if (taken.status === "error") void taken.replaceAsync(source).catch(() => {});
    taken.timeUpdateEventInterval = 0.25;
    taken.muted = muted;
    taken.loop = loop;
    taken.playbackRate = speed;
    from.current = resume.current?.uri === source.uri ? resume.current : null;
    resume.current = null;
    if (autoplay || from.current?.playing) taken.play();
    const watching = taken.addListener("statusChange", ({ status }) => {
      if (status === "error") broken.current?.();
      if (status === "readyToPlay" && from.current) {
        // Even a move to 0 asks a stream's PC for it again.
        if (from.current.at > 0) taken.currentTime = from.current.at;
        from.current = null;
      }
    });
    const ending = taken.addListener("playToEnd", () => ended.current?.());
    setPlayer(taken);
    onPlayer(taken);
    return () => {
      watching.remove();
      ending.remove();
      onPlayer(null);
      if (phoneSmooth) setSmoothActive(taken, false);
      videoPlayers.give(taken);
    };
  }, []);
  // Another address for the same video: the PC's stream from another point, or its saved copy. It goes into the same
  // player, which keeps its last frame up until the new one has a picture.
  useEffect(() => {
    if (!player || loaded.current === source.uri) return;
    loaded.current = source.uri;
    const next = resume.current?.uri === source.uri ? resume.current : null;
    resume.current = null;
    from.current = null;
    let current = true;
    bufferFor(player, source);
    void player
      .replaceAsync(source)
      .then(() => {
        if (current && next && next.at > 0) player.currentTime = next.at;
      })
      .catch(() => {
        if (current) broken.current?.();
      });
    if (next?.playing) player.play();
    return () => {
      current = false;
    };
  }, [player, source.uri]);
  useEffect(() => {
    if (!player) return;
    player.muted = muted;
    player.loop = loop;
    player.playbackRate = speed;
  }, [player, muted, loop, speed]);
  return player ? <VideoSurface player={player} /> : null;
}

/** Material's tools lie on its floating toolbar, dark over a photo in either theme. */
function StageToolbar({ children }: { children: ReactNode }) {
  const { material } = useLook();
  const { dark } = useMaterialSchemes();
  return material ? <View style={[styles.stageToolbar, { backgroundColor: dark.surfaceContainerHigh }]}>{children}</View> : children;
}

/** Classic spreads the tools evenly; Liquid Glass puts those that belong together in one capsule. */
function Group({ children }: { children: ReactNode[] }) {
  const { glass } = useLook();
  if (!glass) return <>{children}</>;
  if (children.length === 0) return <View style={styles.tool} />;
  return (
    <Glass clear control radius={STAGE_TOUCH / 2 + 4} style={styles.capsule}>
      {children}
    </Glass>
  );
}

function Tool({
  label,
  icon,
  off,
  pressed,
  blocked,
  onPress,
  onBlocked,
}: {
  label: string;
  icon: ReactNode;
  off?: boolean;
  pressed?: boolean;
  /** Why it can't be done. The button looks off, and pressing it says why. */
  blocked?: string | null;
  onPress: () => void;
  onBlocked: (why: string) => void;
}) {
  return (
    <StageButton
      accessibilityLabel={label}
      accessibilityState={{ disabled: off || Boolean(blocked), selected: pressed }}
      disabled={off}
      onPress={() => (blocked ? onBlocked(blocked) : onPress())}
    >
      <View style={(off || blocked) && styles.off}>{icon}</View>
    </StageButton>
  );
}

function Page({ page, motion, width, children }: { page: number; motion: ViewerMotion; width: number; children: ReactNode }) {
  const { pager, active, x, y, scale, pulled } = motion;
  const style = useAnimatedStyle(() => {
    const offset = (page - pager.value) * (width + PAGE_GAP);
    if (active.value !== page) {
      // The neighbours get out of the way while a file is dragged off.
      return { opacity: pulled.value > 0.01 ? 0 : 1, transform: [{ translateX: offset }, { translateY: 0 }, { scale: 1 }] };
    }
    return { opacity: 1, transform: [{ translateX: offset + x.value }, { translateY: y.value }, { scale: scale.value }] };
  });
  return <Animated.View style={[StyleSheet.absoluteFill, style]}>{children}</Animated.View>;
}

const PageContent = memo(
  function PageContent({
    session,
    file,
    data,
    thumb,
    connection,
    away,
    copy,
    preview,
    sharp,
    onLoaded,
    onFailed,
  }: {
    session: Session;
    file: ViewerFile;
    data: OfflineIndexFile;
    thumb: ImageSource;
    connection: number;
    away: boolean;
    /** What this phone has of it: its own download, or the file it keeps. */
    copy: string | null;
    /** The filmstrip is passing by: the thumbnail is enough. */
    preview: boolean;
    /** Zoomed in, so every pixel is needed. */
    sharp: boolean;
    /** The picture is on screen in full; the aspect is its width over height. */
    onLoaded: (aspect: number | null) => void;
    onFailed: () => void;
  }) {
    const [failed, setFailed] = useState(-1);
    // A file kept whole that won't open, so the one elsewhere is used instead.
    const [badKept, setBadKept] = useState<string | null>(null);
    const nearest = wholeSource(session, data);
    const best = nearest.uri === badKept ? originalSource(session, data) : nearest;
    // Once the picture is up it stays: one kept meanwhile is the same file, and changing the source shows black.
    const chosen = useRef({ source: best, connection, done: false });
    if (!chosen.current.done || chosen.current.connection !== connection) chosen.current = { source: best, connection, done: chosen.current.done };
    const original = chosen.current.source;
    const prepared = usePreparedPicture(original.uri, preview);
    const still = data.kind === "video" || preview;
    // A photo already decoded when it is first wanted shows at once; one that arrives later fades in.
    const fade = useRef<number | null>(null);
    if (!still) fade.current ??= prepared !== null && prepared !== "coming" ? 0 : SHARPEN_MS;
    // Only the copy: the PC is away, or its file wouldn't load.
    const spare = copy === nearest.uri ? null : copy;
    const local = spare !== null && (away || failed === connection);
    // Null while the decoded photo is on its way: asking for it here too would fetch it twice.
    const full = prepared === "coming" ? null : (prepared ?? original);
    const arrived = (event: ImageLoadEventData) =>
      onLoaded(event.source.width && event.source.height ? event.source.width / event.source.height : null);
    return (
      <>
        {/* Always underneath and never given another source: a view that swaps its picture shows black for a frame. */}
        <Image
          accessibilityLabel={data.kind === "video" ? undefined : file.item.name}
          source={thumb}
          cachePolicy="memory-disk"
          contentFit="contain"
          transition={0}
          style={StyleSheet.absoluteFill}
        />
        {/* The copy on the phone comes first, and the PC's own file comes in over it. */}
        {!still && spare ? (
          <Image source={{ uri: spare }} contentFit="contain" cachePolicy="memory-disk" transition={fade.current} onLoad={arrived} style={StyleSheet.absoluteFill} />
        ) : null}
        {!still && !local && full ? (
          <Image
            key={connection}
            source={full}
            contentFit="contain"
            cachePolicy="memory-disk"
            transition={fade.current}
            onLoad={(event) => {
              chosen.current.done = true;
              arrived(event);
            }}
            onError={() => {
              if (original.uri === nearest.uri && nearest.uri === copy) {
                setBadKept(nearest.uri);
                return;
              }
              setFailed(connection);
              onFailed();
            }}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {/* Decoding at full size is slow, so it waits until a zoom asks for the detail. */}
        {!still && sharp ? (
          <Image
            source={local ? { uri: spare } : original}
            contentFit="contain"
            cachePolicy="memory-disk"
            allowDownscaling={false}
            transition={0}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
      </>
    );
  },
  (a, b) =>
    a.session === b.session &&
    a.data === b.data &&
    a.thumb.uri === b.thumb.uri &&
    a.connection === b.connection &&
    a.away === b.away &&
    a.copy === b.copy &&
    a.preview === b.preview &&
    a.sharp === b.sharp,
);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  clip: { overflow: "hidden" },
  hidden: { opacity: 0 },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4, minHeight: 56 },
  headerOverlay: { position: "absolute", top: 0, left: 0, right: 0 },
  headerCompact: { minHeight: 44 },
  topScrim: { position: "absolute", top: 0, left: 0, right: 0, bottom: -24 },
  bottomOverlay: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bottomScrim: { position: "absolute", top: -48, left: 0, right: 0, bottom: 0 },
  titles: { flex: 1, alignItems: "center" },
  titlesAtStart: { alignItems: "flex-start", paddingHorizontal: 8 },
  day: { color: ON_STAGE, fontWeight: "600", lineHeight: 18 },
  sub: { color: ON_STAGE, opacity: 0.7, fontVariant: ["tabular-nums"] },
  toolbar: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 24, paddingTop: 4 },
  capsule: { flexDirection: "row", gap: 8, padding: 4 },
  stageToolbar: { flex: 1, height: 64, borderRadius: 32, flexDirection: "row", alignItems: "center", justifyContent: "space-evenly", paddingHorizontal: 8 },
  tool: { width: STAGE_TOUCH, height: STAGE_TOUCH, alignItems: "center", justifyContent: "center" },
  off: { opacity: 0.35 },
  messageText: { color: ON_STAGE, textAlign: "center" },
  messageTextWithAction: { flex: 1, textAlign: "left", paddingVertical: 8 },
  messageAction: { minHeight: TOUCH, minWidth: TOUCH, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  messageActionText: { color: ON_STAGE, fontWeight: "600" },
  details: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // Both keep their height before what goes in them is mounted, so the stage never resizes under the picture.
  videoControls: { minHeight: VIDEO_CONTROLS_HEIGHT },
  overVideo: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: OVER_VIDEO },
  // Barely there: RNGH on Android passes touches through handlerless ViewGroups with no background to the stage GestureDetector underneath.
  catchTouch: { backgroundColor: "rgba(0,0,0,0.004)" },
  // Liquid Glass's capsules each have a ground of their own. A trace of color is left, as a bar with none would let
  // touches between its buttons through to the video's gestures.
  overVideoClear: { backgroundColor: "rgba(0,0,0,0.01)" },
  fade: { position: "absolute", left: 0, right: 0, bottom: "100%", height: 64 },
  gone: { display: "none" },
  // Out of sight at its own size, so the filmstrip keeps its place.
  aside: { position: "absolute", left: 0, right: 0, bottom: -1000 },
  filmstrip: { height: FILMSTRIP_HEIGHT },
});
