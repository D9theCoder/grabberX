"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from "react";
import { deleteFile, getFileDetails, getPostMetadata } from "@/app/library/[account]/actions";
import type { FileDetails } from "@/app/library/[account]/actions";
import { downloadFiles, downloadSmoothed, showInFolder } from "@/components/gallery/file-actions";
import { Filmstrip } from "@/components/gallery/filmstrip";
import { ConfirmDelete, deleteBody, deleteOneTitle } from "@/components/gallery/confirm-delete";
import { ExpandIcon, NextIcon, PrevIcon, TrashIcon } from "@/components/gallery/gallery-icons";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import { postLinkLabel } from "@grabberx/shared/lib/post-metadata";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import { lockPageScroll } from "@/components/gallery/scroll-lock";
import { resumePointFor } from "@grabberx/shared/gallery/sections";
import type { ViewerFile } from "@grabberx/shared/gallery/sections";
import { mediaUrl, versionOf, viewUrl } from "@/components/gallery/thumbnail";
import { useSmoothVideo } from "@/components/gallery/use-smooth-video";
import { isWarm, warmImage } from "@/components/gallery/warm";
import { useJustOn } from "@/components/gallery/use-just-on";
import { useZoom } from "@/components/gallery/use-zoom";
import type { ZoomPinch } from "@/components/gallery/use-zoom";
import { useViewerTransition } from "@/components/gallery/viewer-transition";
import type { HeroTarget } from "@/components/gallery/viewer-transition";
import { Toolbar, ToolbarButton, useGlassGroup } from "@/components/gallery/toolbar";
import { COHESION } from "@/components/liquid-glass/engine";
import { GlassCard } from "@/components/liquid-glass/glass-card";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Buffering, SkipFlash, VideoControls } from "@/components/gallery/video-controls";
import {
  useAutoplay,
  useIdleReveal,
  useIsFullscreen,
  togglePlayback,
  useSkipFlash,
  useVideoPrefs,
  useVideoSettings,
} from "@/components/gallery/video-hooks";
import { DEFAULT_SPEED, SKIP_SECONDS, tapRegion } from "@grabberx/shared/gallery/video-player";
import {
  CloudIcon,
  CopyIcon,
  CrossIcon,
  DownloadIcon,
  ExternalIcon,
  FolderIcon,
  InfoIcon,
  MoreIcon,
  PlayIcon,
  SmoothIcon,
  StarIcon,
  StopIcon,
} from "@/components/icons";
import { useContextMenu } from "@/components/context-menu";
import type { MenuEntry } from "@/components/context-menu";
import { cn } from "@/lib/cn";
import { formatBytes } from "@grabberx/shared/lib/format";
import { dayLabel } from "@grabberx/shared/lib/history-groups";
import type { ResumePoint } from "@grabberx/shared/lib/gallery";
import { animate, DURATION, finishedOf } from "@/lib/motion";
import { doubleTapScale, FIT_VIEW, mediaBoundsOf, zoomAt } from "@/components/gallery/zoom";

/** Where the viewer's flight starts and ends. Without a tile it fades. */
export interface LightboxHero {
  open: (file: ViewerFile) => HeroTarget | null;
  /** Scrolls the file's tile into view if it is not, then gives it. */
  close: (file: ViewerFile) => Promise<HeroTarget | null>;
}

export interface LightboxProps {
  /** Every file of the grid, in its order. */
  files: readonly ViewerFile[];
  index: number;
  /** Keyed by file id. */
  dimensions: Record<string, [number, number]>;
  onIndexChange: (index: number) => void;
  /** Called once the viewer has played its exit. */
  onClose: () => void;
  hero?: LightboxHero;
  /** `recycled`: it went to the Recycle Bin, so it can be brought back. */
  onDeleted: (id: string, recycled: boolean, folderRemoved: boolean) => void;
  isFavorite: (file: ViewerFile) => boolean;
  onToggleFavorite: (file: ViewerFile) => void;
  resumeOf: (file: ViewerFile) => ResumePoint | undefined;
  onResume: (file: ViewerFile, position: number, duration: number) => void;
  /** The gallery's own right-click items for the file on show; the lightbox adds Delete. */
  menuEntries?: (file: ViewerFile) => MenuEntry[];
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SLIDESHOW_INTERVAL_MS = 4000;
// A single click on a video plays or pauses it, but only once it is clear the click is not half of a double click.
const SINGLE_CLICK_MS = 250;
const RESUME_SAVE_MS = 5000;
const RAPID_NAV_MS = 220;
const DISSOLVE_MS = 500;
/** The longest the previous picture is held while the next one loads. */
const HOLD_LIMIT_MS = 700;
const WHEEL_SWIPE = 50;
const STATUS_MS = 5000;
const FRAME_HEIGHT = 56;
/** Over the file itself the shade is faint, so the words and icons carry a little of their own. */
const LEGIBLE = "[text-shadow:0_0_3px_rgb(0_0_0/0.6)] [&_svg]:drop-shadow-[0_0_1.5px_rgb(0_0_0/0.6)]";
const ARROWS = [
  { step: -1, label: "Previous", Icon: PrevIcon, side: "left-2" },
  { step: 1, label: "Next", Icon: NextIcon, side: "right-2" },
];

/** The picture left on top while the file under it loads. */
interface Cover {
  src: string;
  /** A thumbnail, stretched to the stage; a full file keeps its own size. */
  fill: boolean;
  /** How long it takes to leave once the file is ready. */
  fade: number;
  /** Where it sat in the stage, which is shorter for a video than for a picture. */
  /** The file's own size, when it is known: a thumbnail grows no bigger than the picture it stands in for. */
  natural?: [number, number];
  box?: { left: number; top: number; width: number; height: number; stageWidth: number };
}

const boxOf = (media: HTMLElement): NonNullable<Cover["box"]> => ({
  left: media.offsetLeft,
  top: media.offsetTop,
  width: media.offsetWidth,
  height: media.offsetHeight,
  stageWidth: media.parentElement?.clientWidth ?? 0,
});

const thumbOf = (file: ViewerFile) => mediaUrl(file.account, "", file.item.path, 480, versionOf(file.item));

const frameGap = (before: ViewerFile, file: ViewerFile) => (before.account === file.account && before.postKey === file.postKey ? 2 : 12);

function FilmFrame({ file }: { file: ViewerFile }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <PlayIcon className="m-auto size-4" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- the cached thumbnail from our own route
    <img src={thumbOf(file)} alt="" decoding="async" draggable={false} onError={() => setMissing(true)} className="size-full object-cover" />
  );
}

const filmLabel = (file: ViewerFile, position: number) => `File ${position + 1}: ${file.item.name}`;
const filmThumb = (file: ViewerFile) => <FilmFrame file={file} />;

export function Lightbox({
  files,
  index,
  dimensions,
  onIndexChange,
  onClose,
  hero,
  onDeleted,
  isFavorite,
  onToggleFavorite,
  resumeOf,
  onResume,
  menuEntries,
}: LightboxProps) {
  const menu = useContextMenu();
  const current = files[index];
  const file = current?.item;
  const account = current?.account ?? "";
  const relative = file?.path ?? "";
  const id = current?.id ?? "";

  const dialog = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const opener = useRef<Element | null>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const previousArrow = useRef<HTMLSpanElement>(null);
  const nextArrow = useRef<HTMLSpanElement>(null);
  const statusBar = useRef<HTMLDivElement>(null);
  const exiting = useRef(false);
  const navigation = useRef({ at: 0, held: false, slideshow: false, scrubbing: false, index });
  /** The picture last painted, which can cover the next one until that is ready. */
  const painted = useRef<Omit<Cover, "fade"> | null>(null);
  const stepRef = useRef<(step: number) => void>(() => {});
  const swipeWheel = useRef({ sum: 0, at: 0, stepped: false });

  const [scale, setScale] = useState(1);
  const [ghost, setGhost] = useState<Cover | null>(null);
  const [shownId, setShownId] = useState("");
  const [scrubbing, setScrubbing] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [details, setDetails] = useState<FileDetails | null>(null);
  /** What gallery-dl saved about the post, for the file it was read for. */
  const [metadata, setMetadata] = useState<{ id: string; post: PostMetadata | null } | null>(null);
  const [size, setSize] = useState<[number, number] | null>(null);
  const [loop, setLoop] = useState(false);
  const prefs = useVideoPrefs();
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const fullscreen = useIsFullscreen();
  const { flash, skip } = useSkipFlash();
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [slideshow, setSlideshow] = useState(false);
  const glass = useGlass();
  const glassGroup = useGlassGroup();
  const shadcn = useShadcn();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [loadFailedId, setLoadFailedId] = useState<string | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchStart = useRef<ZoomPinch | null>(null);
  const panning = useRef(false);
  const dragOrigin = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  // Its line takes room under the stage, so it has to be there before the opening flight measures the stage.
  const [resumed, setResumed] = useState(() => current !== undefined && resumeOf(current) !== undefined);
  const [resetFor, setResetFor] = useState(id);
  if (resetFor !== id) {
    setResetFor(id);
    setSize(null);
    setDetails(null);
    setConfirming(false);
    setStatus("");
    setResumed(current !== undefined && resumeOf(current) !== undefined);
  }
  const deletedId = useRef("");
  // The playback and slideshow effects outlive many renders; they read the latest props from here.
  const latest = useRef({ current, resumeOf, onResume, onIndexChange });
  useEffect(() => {
    latest.current = { current, resumeOf, onResume, onIndexChange };
  });

  const activeMedia = useCallback(
    (): HTMLElement | null => (file?.kind === "video" ? video.current : image.current),
    [file?.kind],
  );

  const setVideo = useCallback((node: HTMLVideoElement | null) => {
    video.current = node;
    setVideoEl(node);
  }, []);

  const zoom = useZoom({ stage, media: activeMedia, onScale: setScale });
  const unlockScroll = useRef<(() => void) | null>(null);
  // Before the transition below: it measures where the picture lands, which must be with the scrollbar already gone.
  useLayoutEffect(() => {
    unlockScroll.current = lockPageScroll();
    return () => unlockScroll.current?.();
  }, []);
  const heroRef = useRef(hero);
  heroRef.current = hero;
  const transition = useViewerTransition({
    root: dialog,
    stage,
    backdrop,
    bars: [
      { ref: header, from: -1 },
      { ref: strip, from: 1 },
      { ref: controls, from: 1 },
      { ref: previousArrow, from: 0 },
      { ref: nextArrow, from: 0 },
      { ref: statusBar, from: 1 },
    ],
    getOpenTarget: () => (latest.current.current ? (heroRef.current?.open(latest.current.current) ?? null) : null),
    getCloseTarget: async () => (latest.current.current ? ((await heroRef.current?.close(latest.current.current)) ?? null) : null),
    ready: size !== null,
    // A video fills the stage however small the file is; only a picture stays at its own size.
    getNaturalSize: () => (file?.kind === "video" ? null : dimensions[id]),
  });

  const frameWidth = useCallback(
    (entry: ViewerFile) => {
      const known = dimensions[entry.id];
      const aspect = known ? known[0] / known[1] : entry.item.kind === "video" ? 16 / 9 : 3 / 2;
      return Math.round(Math.min(120, Math.max(32, FRAME_HEIGHT * aspect)));
    },
    [dimensions],
  );

  useVideoSettings(videoEl, { speed, volume: prefs.volume, muted: prefs.muted });
  useAutoplay(videoEl, prefs.autoplay);
  // Counts the picks made in the player, each of which makes the video again.
  const [algorithmPicks, setAlgorithmPicks] = useState(0);
  const smooth = useSmoothVideo(videoEl, prefs.smooth && file?.kind === "video" && !file.remote, account, file?.path ?? "", speed, algorithmPicks);

  function cancelPendingClick() {
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
  }

  useEffect(() => cancelPendingClick, [id]);

  useEffect(() => {
    opener.current = document.activeElement;
    dialog.current?.focus();
    return () => {
      const target = opener.current;
      // The grid focuses the tile of the file last shown itself; refocusing the one that opened the viewer would undo that.
      if (target instanceof HTMLElement && target.isConnected && !target.matches("[data-index]")) {
        target.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    zoom.discard();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- zoom is stable and only a new file resets
  }, [id]);

  // The delete box takes its focused button with it; without this the keyboard shortcuts would die with it.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) dialog.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  // A fullscreen video gets the whole screen: only the picture and its control bar stay.
  const immersive = fullscreen && file?.kind === "video";
  /** Fullscreen is the file alone, edge to edge. In a window it may have a border. */
  const framed = !fullscreen;
  /** A menu or panel of the control bar is open. */
  const [barOpen, setBarOpen] = useState(false);
  const idle = useIdleReveal(!(barOpen || showDetails || confirming || scrubbing));
  const chromeShown = idle.visible;
  // An action's result is read once, and then it goes.
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), STATUS_MS);
    return () => clearTimeout(timer);
  }, [status]);
  useGlassOverMedia(glass ? dialog : null, id, `${showDetails}:${immersive}`, scrubbing);
  const ghostElement = useRef<HTMLImageElement>(null);
  const starPop = useJustOn(current ? isFavorite(current) : false);

  // Collapsing the chrome takes a focused button with it, and the keyboard shortcuts with that.
  useEffect(() => {
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus();
  }, [immersive]);

  useEffect(() => {
    const element = videoEl;
    const shown = latest.current.current;
    if (!element || !shown) return;
    let ready = false;
    // Only a file that was played or sought is saved, so opening one never overwrites its point.
    let watched = false;
    let savedAt = Date.now();
    const save = () => {
      if (!ready || !watched || !Number.isFinite(element.duration) || element.duration <= 0) return;
      // Saving while the viewer moves off a deleted file would bring its resume point back.
      if (deletedId.current === shown.id) return;
      savedAt = Date.now();
      latest.current.onResume(shown, element.currentTime, element.duration);
    };
    const start = () => {
      ready = true;
      const point = latest.current.resumeOf(shown);
      const resumable = point !== undefined && resumePointFor(point.position, element.duration) !== null;
      if (resumable) element.currentTime = point.position;
      setResumed(resumable);
      if (!element.paused) watched = true;
    };
    const touch = () => {
      if (ready) watched = true;
    };
    const tick = () => {
      if (Date.now() - savedAt >= RESUME_SAVE_MS) save();
    };
    if (element.readyState >= 1) start();
    else element.addEventListener("loadedmetadata", start, { once: true });
    element.addEventListener("playing", touch);
    element.addEventListener("seeking", touch);
    element.addEventListener("timeupdate", tick);
    element.addEventListener("pause", save);
    return () => {
      element.removeEventListener("loadedmetadata", start);
      element.removeEventListener("playing", touch);
      element.removeEventListener("seeking", touch);
      element.removeEventListener("timeupdate", tick);
      element.removeEventListener("pause", save);
      save();
    };
  }, [videoEl]);

  // On a page opened at a video the file can fail before React listens for it.
  useEffect(() => {
    if (videoEl?.error) setLoadFailedId(latest.current.current?.id ?? null);
  }, [videoEl]);

  useEffect(() => {
    if ((!showDetails && !confirming) || relative === "") return;
    let cancelled = false;
    void getFileDetails(account, relative).then((result) => {
      if (!cancelled) setDetails(result);
    });
    return () => {
      cancelled = true;
    };
  }, [account, relative, showDetails, confirming]);

  useEffect(() => {
    if (!showDetails || relative === "" || metadata?.id === id) return;
    let cancelled = false;
    getPostMetadata(account, relative)
      .catch(() => null)
      .then((post) => {
        if (!cancelled) setMetadata({ id, post });
      });
    return () => {
      cancelled = true;
    };
  }, [account, relative, id, showDetails, metadata?.id]);

  useEffect(() => {
    if (scrubbing) return;
    for (const step of [1, -1, 2, -2]) {
      const neighbour = files[index + step];
      if (neighbour?.item.kind === "image") warmImage(viewUrl(neighbour.account, neighbour.item));
    }
  }, [files, index, scrubbing]);

  useEffect(() => {
    const element = stage.current;
    if (!element || !file) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      // A two-finger swipe sideways turns the page, once per swipe; its momentum is part of the same one.
      if (!event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY) && zoom.view().scale <= 1.01) {
        const swipe = swipeWheel.current;
        const now = performance.now();
        if (now - swipe.at > 200) Object.assign(swipe, { sum: 0, stepped: false });
        swipe.at = now;
        swipe.sum += event.deltaX;
        if (!swipe.stepped && Math.abs(swipe.sum) > WHEEL_SWIPE) {
          swipe.stepped = true;
          stepRef.current(Math.sign(swipe.sum));
        }
        return;
      }
      const { px, py } = fromCentre(event.clientX, event.clientY);
      zoom.wheel(event, px, py);
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [file, zoom, id]);

  /** A point on screen as the zoom measures it: from the middle of the stage. */
  function fromCentre(clientX: number, clientY: number) {
    const rect = stage.current!.getBoundingClientRect();
    return { px: clientX - rect.left - rect.width / 2, py: clientY - rect.top - rect.height / 2 };
  }

  /** The distance between the two fingers down, and the point halfway. */
  function fingers() {
    const [a, b] = [...pointers.current.values()];
    return { distance: Math.hypot(a!.x - b!.x, a!.y - b!.y), ...fromCentre((a!.x + b!.x) / 2, (a!.y + b!.y) / 2) };
  }

  function toggleActualSize(event: { clientX: number; clientY: number }) {
    const element = activeMedia();
    if (!element || !stage.current) return;
    if (zoom.view().scale > 1.01) {
      zoom.reset(true);
      return;
    }
    const intrinsicWidth =
      element instanceof HTMLVideoElement
        ? element.videoWidth
        : element instanceof HTMLImageElement
          ? element.naturalWidth
          : 0;
    const target = doubleTapScale(intrinsicWidth, element.clientWidth, 2);
    const { px, py } = fromCentre(event.clientX, event.clientY);
    zoom.animateTo(zoomAt(FIT_VIEW, target, px, py, mediaBoundsOf(stage.current, element)));
  }

  function onStageClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (file?.kind !== "video") return;
    cancelPendingClick();
    if (event.detail > 1) return;
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      togglePlayback(video.current);
    }, SINGLE_CLICK_MS);
  }

  // A video never zooms on double click: the outer thirds skip and the middle does nothing. Images keep the zoom toggle.
  function onStageDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    cancelPendingClick();
    const stageEl = stage.current;
    if (file?.kind === "video") {
      if (!stageEl) return;
      const rect = stageEl.getBoundingClientRect();
      const region = tapRegion(event.clientX, rect.left, rect.width);
      if (region !== "middle") skip(video.current, region === "back" ? -SKIP_SECONDS : SKIP_SECONDS);
      return;
    }
    toggleActualSize(event);
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!file || exiting.current) return;
    zoom.grab();
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) {
      dragOrigin.current = { x: event.clientX, y: event.clientY };
      dragged.current = false;
    }
    if (pointers.current.size === 2) {
      const { distance, px, py } = fingers();
      pinchStart.current = { startDistance: distance, startPx: px, startPy: py, startView: zoom.view() };
      dragged.current = true;
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2 && pinchStart.current) {
      const { distance, px, py } = fingers();
      zoom.pinch(pinchStart.current, distance, px, py);
      dragged.current = true;
      return;
    }
    if (zoom.view().scale > 1.01) {
      const dx = event.clientX - previous.x;
      const dy = event.clientY - previous.y;
      if (dragOrigin.current && Math.hypot(event.clientX - dragOrigin.current.x, event.clientY - dragOrigin.current.y) > 3) {
        dragged.current = true;
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }
      panning.current = true;
      zoom.pan(dx, dy, performance.now());
    }
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const wasPinching = pinchStart.current !== null;
    if (pointers.current.size < 2) pinchStart.current = null;
    if (pointers.current.size === 0) {
      dragOrigin.current = null;
      if (wasPinching || panning.current) zoom.release(performance.now(), !wasPinching);
      panning.current = false;
    }
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    // The whole page, not the viewer's own element: menus, questions and tooltips are drawn at the end of the page, and
    // nothing outside the fullscreen element is ever seen.
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  }
  // Leaving by a link or a deleted last file has to give the screen back too.
  useEffect(
    () => () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    },
    [],
  );

  const go = useCallback(
    (step: number, held = false) => {
      const next = index + step;
      if (next < 0 || next >= files.length) return;
      navigation.current.held = held;
      navigation.current.slideshow = false;
      onIndexChange(next);
    },
    [index, files.length, onIndexChange],
  );
  stepRef.current = go;

  /** A video fills the stage however small it is. */
  const naturalOf = (entry: ViewerFile) => (entry.item.kind === "image" ? dimensions[entry.id] : undefined);

  function onScrub(on: boolean) {
    navigation.current.scrubbing = on;
    setScrubbing(on);
    // The thumbnail the scrub was showing stays until the file itself is ready.
    const shown = latest.current.current;
    setGhost(!on && shown ? { src: thumbOf(shown), fill: true, natural: naturalOf(shown), fade: DURATION.press } : null);
  }

  const jumpRandom = useCallback(() => {
    if (files.length <= 1) return;
    let next = Math.floor(Math.random() * (files.length - 1));
    if (next >= index) next += 1;
    onIndexChange(next);
  }, [files.length, index, onIndexChange]);

  // A video in a slideshow plays to its end, then the slideshow goes on. Before this it stopped there for good.
  useEffect(() => {
    if (!slideshow || loop || !videoEl || files.length <= 1) return;
    const next = () => {
      if (confirming) return;
      navigation.current.slideshow = true;
      latest.current.onIndexChange((index + 1) % files.length);
    };
    videoEl.addEventListener("ended", next);
    return () => videoEl.removeEventListener("ended", next);
  }, [slideshow, loop, videoEl, files.length, index, confirming]);

  // Auto-advance during slideshow (paused while zoomed, confirming delete, or viewing a video until it ends).
  useEffect(() => {
    if (!slideshow || confirming || scale > 1.01 || file?.kind === "video" || files.length <= 1) return;
    const timer = setTimeout(() => {
      navigation.current.slideshow = true;
      latest.current.onIndexChange((index + 1) % files.length);
    }, SLIDESHOW_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [slideshow, confirming, scale, file?.kind, files.length, index]);

  // The picture that was on show stays on top until the next one is decoded, so no step ever shows an empty stage.
  // It then dissolves: slowly in a slideshow, quickly on a single step, at once when files are going by fast.
  useLayoutEffect(() => {
    const state = navigation.current;
    const previousIndex = state.index;
    const now = performance.now();
    const rapid = state.held || now - state.at < RAPID_NAV_MS;
    state.index = index;
    state.at = now;
    if (previousIndex === index || exiting.current || state.scrubbing || !painted.current) return;
    const ready = current?.item.kind === "image" && isWarm(viewUrl(current.account, current.item));
    const fade = state.slideshow ? DISSOLVE_MS : rapid || ready ? 0 : DURATION.press;
    const { box } = painted.current;
    setGhost({ ...painted.current, box: box?.stageWidth === stage.current?.clientWidth ? box : undefined, fade });
    // Only a change of file replays it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  useEffect(() => {
    if (!ghost) return;
    if (shownId !== id) {
      const timer = setTimeout(() => setGhost(null), HOLD_LIMIT_MS);
      return () => clearTimeout(timer);
    }
    const element = ghostElement.current;
    if (!element || ghost.fade === 0) {
      setGhost(null);
      return;
    }
    let cancelled = false;
    // Filled: without it the cover is back at full strength from the end of the fade until React has taken it out.
    const fade = animate(element, [{ opacity: 1 }, { opacity: 0 }], { duration: ghost.fade, easing: "linear", fill: "forwards" });
    void finishedOf(fade).then(() => {
      if (!cancelled) setGhost(null);
    });
    return () => {
      cancelled = true;
      // The same element can be the next cover, which must not start out faded.
      fade?.cancel();
    };
  }, [ghost, shownId, id]);

  const requestClose = useCallback(async () => {
    if (exiting.current) return;
    exiting.current = true;
    zoom.reset(false);
    // The page's scrollbar comes back now, so the tile the viewer flies to is where it will stay.
    unlockScroll.current?.();
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    await transition.exit();
    onClose();
  }, [transition, onClose, zoom]);

  function startOver() {
    const element = video.current;
    if (element && current) {
      element.currentTime = 0;
      onResume(current, 0, element.duration);
    }
    setResumed(false);
    dialog.current?.focus();
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (exiting.current) {
      event.preventDefault();
      return;
    }
    idle.reveal();
    // An open menu in the viewer takes arrows and Escape for itself.
    if ((event.target as Element).closest("[role=menu]")) return;
    if (event.key === "Tab") {
      const items = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === dialog.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (confirming) {
        if (!busy) setConfirming(false);
      } else if (!document.fullscreenElement) void requestClose();
      return;
    }
    // Ctrl+R, Ctrl+F and Ctrl+0 are the window's own, not the viewer's R, F and 0.
    if (confirming || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA";
    if (typing) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1, event.repeat);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1, event.repeat);
    } else if (event.key === "Delete" && file) {
      event.preventDefault();
      setSlideshow(false);
      setConfirming(true);
    } else if ((event.key === "r" || event.key === "R") && files.length > 1) {
      event.preventDefault();
      jumpRandom();
    } else if (event.key === "f" || event.key === "F") {
      event.preventDefault();
      toggleFullscreen();
    } else if ((event.key === "l" || event.key === "L") && current) {
      event.preventDefault();
      onToggleFavorite(current);
    } else if (event.key === "i" || event.key === "I") {
      event.preventDefault();
      setShowDetails((open) => !open);
    } else if (event.key === " " && file?.kind === "video" && target.tagName !== "VIDEO" && target.tagName !== "BUTTON") {
      event.preventDefault();
      togglePlayback(video.current);
    } else if ((event.key === "+" || event.key === "=") && file) {
      zoom.zoomBy(1.5);
    } else if (event.key === "-" && file) {
      zoom.zoomBy(1 / 1.5);
    } else if (event.key === "0" && file) {
      zoom.reset(true);
    }
  }

  async function copyPath() {
    const current = details?.ok ? details : await getFileDetails(account, relative);
    if (!current.ok) {
      setStatus(current.error);
      return;
    }
    try {
      await navigator.clipboard.writeText(current.absolutePath);
      setStatus("Path copied");
    } catch {
      setStatus("The path couldn't be copied.");
    }
  }

  function openInExplorer() {
    if (!file) return;
    void showInFolder(account, file.path).then(
      (ok) => setStatus(ok ? (window.gatherShell ? "Shown in folder" : "Opened the account folder") : "The folder couldn't be opened."),
      () => setStatus("The folder couldn't be opened."),
    );
  }

  async function confirmDelete() {
    if (!file) return;
    setBusy(true);
    try {
      const info = await getFileDetails(account, relative);
      if (!info.ok) {
        setStatus(info.error);
        return;
      }
      let trashed = false;
      if (info.recycle) {
        const shell = window.gatherShell;
        if (!shell?.trashItem) {
          setStatus("Moving a file to the Recycle Bin needs the desktop app.");
          return;
        }
        // What the shell won't take, the server moves to the Recycle Bin itself.
        trashed = await shell.trashItem(info.absolutePath);
      }
      const result = await deleteFile(account, relative, trashed);
      if (!result.ok) {
        setStatus(result.error);
        return;
      }
      setConfirming(false);
      deletedId.current = id;
      onDeleted(id, info.recycle, result.folderRemoved === true);
    } catch (error) {
      console.error(error);
      setStatus("The file couldn't be deleted.");
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  if (!current || !file) return null;

  const favorite = isFavorite(current);
  const post = postInfoOf(file.name, current.site);
  // The post's own metadata, where gallery-dl saved it, is better than what the file name gives.
  const saved = metadata?.id === id ? metadata.post : null;
  const postDate = saved?.postedAt != null ? new Date(saved.postedAt) : (post?.date ?? null);
  const postLink = saved?.url ? { url: saved.url, label: postLinkLabel(saved.url) } : post?.url ? { url: post.url, label: post.label ?? "Open the post" } : null;
  const source = viewUrl(account, file);
  /** The saved smoothed copy while it is what plays; a stream that is still being made has nothing to download. */
  const smoothed = smooth.url?.startsWith("/api/smooth/file") ? smooth.url : null;
  // Until the file is looked up, the desktop app is what recycles.
  const recycle = details?.ok ? details.recycle : typeof window !== "undefined" && window.gatherShell !== undefined;
  const zoomed = scale > 1.01;
  const loadFailed = loadFailedId === id;
  const mediaStyle = { visibility: transition.mediaHidden ? ("hidden" as const) : undefined };
  const cover: Omit<Cover, "fade"> | null = scrubbing ? { src: thumbOf(current), fill: true, natural: naturalOf(current) } : ghost;
  const smoothedItem =
    smoothed === null ? [] : [{ label: "Download smoothed video", icon: <SmoothIcon />, onSelect: () => downloadSmoothed(smoothed) }];

  /** What has no button of its own in the bar, of what a right click offers. */
  function moreEntries(shown: ViewerFile): MenuEntry[] {
    const inBar = /favorites$|^Download|^Show in folder$|^Open account folder$|^Copy path$/;
    return [
      ...(file?.remote ? [] : [{ label: "Copy path", icon: <CopyIcon />, onSelect: () => void copyPath() }]),
      ...(menuEntries?.(shown) ?? []).filter((entry) => entry !== "separator" && !inBar.test(entry.label)),
    ];
  }

  /** The file under the cover can be drawn: keep it as the next cover, and let this one go. */
  function onShown(painting: Omit<Cover, "fade">, pixels: [number, number]) {
    setLoadFailedId(null);
    painted.current = painting;
    setSize(pixels);
    setShownId(id);
  }

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={`${file.name}, ${index + 1} of ${files.length}`}
      data-viewer
      // The look reads this to draw dark: the viewer's ground is dark whatever the app's theme is.
      data-theme={glass || shadcn ? "dark" : undefined}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      {...idle.viewerProps}
      className={cn("fixed inset-0 z-50 flex flex-col text-on-stage outline-none [--focus:var(--color-on-stage)]", !chromeShown && "cursor-none [&_*]:cursor-none!")}
    >
      <div ref={backdrop} aria-hidden="true" data-testid="viewer-backdrop" className="absolute inset-0 -z-10 bg-stage" />

      <div className="relative flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
        {immersive ? null : (
          <div
            ref={header}
            data-viewer-part="header"
            data-viewer-chrome=""
            className={cn(
              "absolute inset-x-0 top-0 z-20 flex flex-wrap items-center justify-between gap-x-4 px-2 py-1.5 transition-opacity duration-menu",
              glass ? "pointer-events-none [&>*]:pointer-events-auto" : `bg-linear-to-b from-stage/60 via-stage/25 to-transparent pb-3 ${LEGIBLE}`,
              framed && "roomy:relative roomy:bg-none roomy:pb-1.5",
              chromeShown ? "opacity-100" : "pointer-events-none opacity-0 [&_*]:pointer-events-none",
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              <ViewerTitle glass={glass}>
                <span className="truncate text-label font-semibold" title={file.name}>
                  {postDate ? `${dayLabel(postDate)} · ${account}` : account}
                </span>
                <span className="flex-none text-small text-on-stage/80 tabular-nums" aria-live="polite">
                  {index + 1} of {files.length}
                </span>
                {file.remote ? (
                  <span title="On Google Drive" className="inline-flex flex-none items-center text-on-stage/75">
                    <CloudIcon className="size-3.5" />
                  </span>
                ) : null}
                {current.parts > 1 ? (
                  <span className="flex-none text-small text-on-stage/80 tabular-nums">
                    {current.part + 1} of {current.parts} in this post
                  </span>
                ) : null}
              </ViewerTitle>
            </div>
            <Toolbar label="Viewer actions" className="ml-auto flex-wrap justify-end">
              {glassGroup(
                "This file",
                <>
                  <ToolbarButton
                    label={favorite ? "Remove from favorites (L)" : "Add to favorites (L)"}
                    pressed={favorite}
                    onClick={() => onToggleFavorite(current)}
                  >
                    <StarIcon className={cn(starPop && "motion-pop-in")} fill={favorite ? "currentColor" : "none"} />
                  </ToolbarButton>
                  <ToolbarButton
                    label="Download"
                    onClick={(event) => {
                      // With a smoothed copy on screen there are two files to choose from.
                      if (smoothed === null) downloadFiles(account, [file.path]);
                      else menu.open(event, file.name, [...smoothedItem, { label: "Download original video", onSelect: () => downloadFiles(account, [file.path]) }]);
                    }}
                  >
                    <DownloadIcon />
                  </ToolbarButton>
                </>,
              )}
              {glassGroup(
                "View",
                <>
                  {files.length > 1 ? (
                    <ToolbarButton label={slideshow ? "Stop slideshow" : "Slideshow"} pressed={slideshow} onClick={() => setSlideshow((on) => !on)}>
                      {slideshow ? <StopIcon /> : <PlayIcon />}
                    </ToolbarButton>
                  ) : null}
                  <ToolbarButton label="Details (I)" pressed={showDetails} onClick={() => setShowDetails((open) => !open)}>
                    <InfoIcon />
                  </ToolbarButton>
                  <ToolbarButton label="Fullscreen (F)" onClick={toggleFullscreen}>
                    <ExpandIcon />
                  </ToolbarButton>
                  {file.remote ? null : (
                    <ToolbarButton label="Show in folder" onClick={openInExplorer}>
                      <FolderIcon />
                    </ToolbarButton>
                  )}
                  <ToolbarButton label="More" aria-haspopup="menu" aria-expanded={false} onClick={(event) => menu.open(event, file.name, moreEntries(current))}>
                    <MoreIcon strokeWidth={2.5} />
                  </ToolbarButton>
                </>,
              )}
              {/* What removes stands apart from what doesn't. */}
              {glassGroup(
                "Remove",
                <ToolbarButton label="Delete" onClick={() => setConfirming(true)} className={glass ? undefined : "mx-5"}>
                  <TrashIcon />
                </ToolbarButton>,
                "mx-4",
              )}
              {glassGroup(
                "Viewer",
                <ToolbarButton label="Close (Esc)" onClick={() => void requestClose()}>
                  <CrossIcon />
                </ToolbarButton>,
              )}
            </Toolbar>
          </div>
        )}
        {/*
          * In a window with room to spare (`roomy`) the file lies between the controls, with a border round it. In a small one
          * it has the whole window and the controls float over it, so they never crush it. Either way it stays put as they hide.
          */}
        <div data-viewer-part={immersive ? undefined : "stage"} className="relative flex min-h-0 flex-1 flex-col">
        <div className={cn("relative flex min-h-0 flex-1", framed && "roomy:px-16 roomy:py-2")}>
        <SkipFlash flash={flash} />
        {file.kind === "video" ? <Buffering key={`${id} buffering`} video={videoEl} /> : null}
        <div
          ref={stage}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onClickCapture={(event) => {
            if (dragged.current) {
              event.preventDefault();
              event.stopPropagation();
              dragged.current = false;
            }
          }}
          onClick={onStageClick}
          onDoubleClick={onStageDoubleClick}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            menu.open(event, file.name, [
              ...(menuEntries?.(current) ?? []),
              ...smoothedItem,
              "separator" as const,
              { label: "Delete", icon: <TrashIcon />, shortcut: "Del", danger: true, onSelect: () => setConfirming(true) },
            ]);
          }}
          style={{ touchAction: "none" }}
          className={`relative flex min-w-0 flex-1 items-center justify-center ${cover?.box && !zoomed ? "" : "overflow-hidden"} ${
            zoomed ? "cursor-grab active:cursor-grabbing" : file.kind === "image" ? "cursor-zoom-in" : ""
          }`}
        >
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element -- a cached picture standing in until the file is ready
            <img
              ref={ghostElement}
              data-viewer-cover=""
              src={cover.src}
              alt=""
              draggable={false}
              style={{
                ...mediaStyle,
                ...(cover.box
                  ? { left: cover.box.left, top: cover.box.top, width: cover.box.width, height: cover.box.height }
                  : cover.natural
                    ? { maxWidth: cover.natural[0], maxHeight: cover.natural[1] }
                    : {}),
              }}
              className={cn(
                "pointer-events-none absolute z-10 select-none object-contain",
                cover.box ? "" : cover.fill ? "inset-0 m-auto size-full" : "max-h-full max-w-full",
              )}
            />
          ) : null}
          {scrubbing ? null : file.kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element -- the original file from our own route, shown at full size
            <img
              key={id}
              ref={image}
              data-viewer-media=""
              data-glass-src={glass ? thumbOf(current) : undefined}
              src={source}
              alt={file.name}
              draggable={false}
              decoding="async"
              onLoad={(event) => {
                const element = event.currentTarget;
                // Decoded off the main thread first, so the cover leaves only when this can be drawn in the same frame.
                void Promise.resolve(element.decode?.())
                  .catch(() => {})
                  .then(() => {
                    if (image.current === element) onShown({ src: source, fill: false, box: boxOf(element) }, [element.naturalWidth, element.naturalHeight]);
                  });
              }}
              onError={() => setLoadFailedId(id)}
              style={mediaStyle}
              className="max-h-full max-w-full select-none object-contain"
            />
          ) : (
            <video
              key={id}
              ref={setVideo}
              src={smooth.url ?? source}
              poster={smooth.still ?? thumbOf(current)}
              playsInline
              loop={loop}
              onLoadedMetadata={(event) => {
                const element = event.currentTarget;
                onShown({ src: thumbOf(current), fill: true, box: boxOf(element) }, [element.videoWidth, element.videoHeight]);
              }}
              onError={() => (smooth.url ? smooth.fail() : setLoadFailedId(id))}
              style={mediaStyle}
              // Fills the stage, so the poster, the first frame and the flight into them are all one size.
              className="size-full object-contain"
            >
              <track kind="captions" />
            </video>
          )}
          {file.remote && shownId !== id && !loadFailed ? (
            <div
              role="status"
              className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full bg-stage/85 px-3 py-1 text-small text-on-stage/90"
            >
              Loading from Google Drive…
            </div>
          ) : null}
          {loadFailed ? (
            <div
              role="alert"
              className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-stage/90 px-6 text-center"
            >
              <p className="m-0 text-label text-on-stage">
                {file.remote ? "Couldn't load this file from Google Drive." : "Couldn't load this file."}
              </p>
              {file.remote ? (
                <p className="m-0 max-w-md text-small text-on-stage/75">
                  Check your internet connection or sign in again under Settings → Drive.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
        </div>

        <div
          data-viewer-chrome=""
          className={cn(
            "absolute inset-x-0 bottom-0 z-20 flex flex-col transition-opacity duration-menu",
            glass
              ? "pointer-events-none [&>*]:pointer-events-auto"
              : shadcn
                ? `bg-linear-to-t from-stage/70 via-stage/35 to-transparent pt-3 ${LEGIBLE}`
                : `bg-linear-to-t from-stage/60 via-stage/25 to-transparent pt-3 ${LEGIBLE}`,
            framed && "roomy:relative roomy:bg-none roomy:pt-0",
            files.length <= 1 && !immersive && "pb-4",
            chromeShown ? "opacity-100" : "pointer-events-none opacity-0 [&_*]:pointer-events-none",
          )}
        >
          {file.kind === "video" ? (
            <div
              ref={controls}
              data-viewer-part={immersive ? undefined : "controls"}
              className={immersive ? (glass ? "px-4 pb-4" : shadcn ? "" : "px-6 pb-6") : glass ? "px-4 pb-2" : undefined}
            >
              <VideoControls
                video={videoEl}
                prefs={prefs}
                smooth={file.remote ? "unavailable" : smooth.state}
                onAlgorithm={() => setAlgorithmPicks((count) => count + 1)}
                speed={speed}
                onSpeedChange={setSpeed}
                loop={loop}
                onLoop={() => setLoop((on) => !on)}
                onPanel={setBarOpen}
                onSkip={(delta) => skip(video.current, delta)}
                onFullscreen={toggleFullscreen}
                fullscreen={fullscreen}
                onPointerDone={() => dialog.current?.focus()}
              />
              {resumed && !immersive ? (
                <p data-viewer-part="resumed" className="m-0 flex flex-none items-center gap-3 px-4 pb-1 text-small">
                  <span className="text-on-stage/80">Resumed where you left off</span>
                  <button type="button" onClick={startOver} className="rounded-sm py-1 underline underline-offset-4">
                    Start over
                  </button>
                </p>
              ) : null}
            </div>
          ) : null}
          {files.length > 1 && !immersive ? (
            <div ref={strip} data-viewer-part="strip" className="min-w-0 flex-none [@media(max-height:520px)]:hidden">
              <Filmstrip
                files={files}
                index={index}
                height={FRAME_HEIGHT}
                widthOf={frameWidth}
                gapOf={frameGap}
                labelOf={filmLabel}
                renderThumb={filmThumb}
                onScrub={onScrub}
                onPick={(position) => {
                  go(position - index);
                  // The clicked frame can leave the strip; without this the keyboard shortcuts would die with it.
                  dialog.current?.focus();
                }}
              />
            </div>
          ) : null}
        </div>
        {/* Positioned by a wrapper: the button itself is `relative`, which would win over `absolute`. */}
        {ARROWS.map(({ step, label, Icon, side }) => (
          <span
            key={step}
            ref={step < 0 ? previousArrow : nextArrow}
            data-viewer-part="arrow"
            data-viewer-chrome=""
            className={cn(
              "absolute top-1/2 z-10 -translate-y-1/2 transition-opacity duration-menu",
              side,
              chromeShown ? "opacity-100" : "pointer-events-none opacity-0 [&_*]:pointer-events-none",
            )}
          >
            {glassGroup(
              `${label} file`,
              <ToolbarButton label={label} onClick={() => go(step)} disabled={!files[index + step]} className={glass ? undefined : "bg-stage/60"}>
                <Icon />
              </ToolbarButton>,
            )}
          </span>
        ))}
        </div>
        </div>

        {showDetails && !immersive ? (
          <aside aria-label="Details" data-viewer-part="details" className="motion-fade-in w-80 flex-none overflow-y-auto border-l border-on-stage/20 p-4 text-label">
            <dl className="m-0 flex flex-col gap-3">
              <Detail
                term="Posted"
                value={postDate ? dayLabel(postDate) : "Unknown"}
              />
              {saved?.caption ? (
                <div>
                  <dt className="text-small text-on-stage/70">Caption</dt>
                  <dd className="m-0 break-words whitespace-pre-line">{saved.caption}</dd>
                </div>
              ) : null}
              <Detail term="Account" value={account} mono />
              <Detail term="Dimensions" value={size ? `${size[0]} × ${size[1]}` : "…"} />
              <Detail term="Size" value={formatBytes(file.size)} />
              <Detail term="File" value={file.name} mono />
              {details?.ok ? <Detail term="Path" value={details.absolutePath} mono /> : null}
              <div>
                <dt className="text-small text-on-stage/70">Original post</dt>
                <dd className="m-0">
                  {postLink ? (
                    <a
                      href={postLink.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 underline underline-offset-4"
                    >
                      {postLink.label}
                      <ExternalIcon className="size-3.5" />
                    </a>
                  ) : (
                    "Unknown"
                  )}
                </dd>
              </div>
            </dl>
          </aside>
        ) : null}

        <ConfirmDelete
          open={confirming}
          title={deleteOneTitle(file.kind)}
          body={deleteBody(1, recycle, file.remote ? 1 : 0)}
          busy={busy}
          tone="viewer"
          onCancel={() => setConfirming(false)}
          onConfirm={() => void confirmDelete()}
        />
      </div>

      {transition.overlay}

      {/* A failed action still has to be readable in fullscreen; only takes space when non-empty. */}
      {!status ? null : (
        <div
          ref={statusBar}
          data-viewer-part="status"
          role="status"
          aria-live="polite"
          className="absolute inset-x-0 bottom-0 z-30 border-t border-on-stage/20 bg-stage/90 px-4 py-1 text-small text-on-stage/85"
        >
          {status}
        </div>
      )}
    </div>
  );
}

/** The cover over a new file has left by then. */
const AFTER_FADE_MS = DURATION.press + 60;

const lookAgain = (root: HTMLElement) =>
  root.querySelectorAll("[data-glass-host]").forEach((host) => host.dispatchEvent(new Event("glass-measure")));

/**
 * The kit's glass pictures what lies behind it and keeps that picture until the glass itself changes. In the viewer
 * what changes is behind it (it fades in, the photo is swapped), so the glass is told to look again.
 */
function useGlassOverMedia(viewer: RefObject<HTMLDivElement | null> | null, shown: string, layout: string, scrubbing: boolean) {
  const passing = useRef(scrubbing);
  const lookSoon = useRef<(delay: number) => void>(() => {});

  useEffect(() => {
    const root = viewer?.current;
    if (!root) return;
    // Glass bodies that overlap on screen melt into one, and the page under the viewer has buttons of its own there.
    const merging = COHESION.on;
    COHESION.on = false;
    let timer = 0;
    // A look draws the whole picture again for every glass button, so a file gets one, however much arrives for it.
    lookSoon.current = (delay) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => lookAgain(root), delay);
    };
    // A picture or a video frame that arrives later. These don't bubble, so they're caught on the way down. No glass
    // lies over the strip, and the pictures passing while it is scrolled are gone before they could be drawn.
    const arrived = (event: Event) => {
      if (passing.current || (event.target as Element).closest('[data-viewer-part="strip"]')) return;
      lookSoon.current(AFTER_FADE_MS);
    };
    root.addEventListener("load", arrived, true);
    root.addEventListener("loadeddata", arrived, true);
    return () => {
      COHESION.on = merging;
      window.clearTimeout(timer);
      lookSoon.current = () => {};
      root.removeEventListener("load", arrived, true);
      root.removeEventListener("loadeddata", arrived, true);
    };
  }, [viewer]);

  useEffect(() => {
    passing.current = scrubbing;
    // The file's own picture usually arrives sooner and takes this look's place.
    if (!scrubbing) lookSoon.current(500);
  }, [viewer, shown, scrubbing]);

  // After the entrance, or the stage changing its size, has come to rest.
  useEffect(() => {
    const root = viewer?.current;
    if (!root) return;
    const timers = [200, 500, 1000].map((delay) => window.setTimeout(() => lookAgain(root), delay));
    return () => timers.forEach(clearTimeout);
  }, [viewer, layout]);
}

/** The file's place and name: in the header's row, or on its own card of glass over the picture. */
function ViewerTitle({ glass, children }: { glass: boolean; children: ReactNode }) {
  if (!glass) return children;
  return <GlassCard className="pointer-events-auto flex h-12 min-w-0 items-center gap-3 rounded-full px-4">{children}</GlassCard>;
}

function Detail({ term, value, mono = false }: { term: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-small text-on-stage/70">{term}</dt>
      <dd className={`m-0 break-all ${mono ? "font-mono text-code" : ""}`}>{value}</dd>
    </div>
  );
}
