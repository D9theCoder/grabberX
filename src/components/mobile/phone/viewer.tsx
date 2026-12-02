"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { fileIdOf } from "@/components/gallery/sections";
import type { ViewerFile } from "@/components/gallery/sections";
import { useJustOn } from "@/components/gallery/use-just-on";
import { useZoom } from "@/components/gallery/use-zoom";
import type { ZoomPinch } from "@/components/gallery/use-zoom";
import { SkipFlash, VideoControls } from "@/components/gallery/video-controls";
import {
  updateVideoPrefs,
  useIdleReveal,
  useIsFullscreen,
  useSkipFlash,
  useVideoPrefs,
  useVideoSettings,
} from "@/components/gallery/video-hooks";
import { DEFAULT_SPEED, SKIP_SECONDS, tapRegion } from "@/components/gallery/video-player";
import { useViewerTransition } from "@/components/gallery/viewer-transition";
import type { HeroTarget } from "@/components/gallery/viewer-transition";
import { doubleTapScale, FIT_VIEW, zoomAt } from "@/components/gallery/zoom";
import { BackIcon, DownloadIcon, InfoIcon, MoreIcon, StarIcon } from "@/components/icons";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { TrashIcon } from "@/components/gallery/gallery-icons";
import { PhoneConfirm } from "@/components/mobile/phone/confirm";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { PhoneSheet } from "@/components/mobile/phone/sheet";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { ViewerDetails, viewerTitle } from "@/components/mobile/phone/viewer-info";
import { ViewerSlide } from "@/components/mobile/phone/viewer-slide";
import { cn } from "@/lib/cn";
import {
  animate,
  clamp,
  DURATION,
  finishedOf,
  rubberBand,
  settleDuration,
  settleEasing,
  SPRINGS,
  springCurve,
  VelocityTracker,
} from "@/lib/motion";

const SWIPE_GAP = 16;
const DRAG_THRESHOLD = 6;
const VERTICAL_SWIPE = 60;
const DISMISS_DISTANCE = 110;
const DISMISS_VELOCITY = 0.6;
const DISMISS_MIN_SCALE = 0.8;
const DOUBLE_TAP_MS = 280;
// A lone tap acts a little after the double-tap window closes.
const TAP_MS = DOUBLE_TAP_MS + 5;
const FILMSTRIP_REACH = 8;
const FILMSTRIP_HEIGHT = 60;
const ICON_BUTTON =
  "inline-flex size-11 flex-none items-center justify-center rounded-md disabled:cursor-not-allowed disabled:text-on-stage/35";

function releaseOrientation(): void {
  try {
    screen.orientation?.unlock?.();
  } catch {
    // Not every browser lets a page hold the orientation, so there is nothing to give back.
  }
}

/** Where the viewer's flight starts and ends. Without it the viewer fades in and out. */
export interface PhoneViewerHero {
  open: (file: ViewerFile) => HeroTarget | null;
  /** Scrolls the file's tile into view if it is not, then gives it. */
  close: (file: ViewerFile) => Promise<HeroTarget | null>;
}

export interface PhoneViewerProps {
  files: ViewerFile[];
  index: number;
  media: PhoneMedia;
  /** `fileIdOf(account, postKey)`. */
  favorites: ReadonlySet<string>;
  onIndex: (next: number) => void;
  /** Asks to close; the viewer then leaves through its exit animation if `closing` and `onExited` are wired. */
  onClose: () => void;
  /** True once a close was asked for: the viewer plays its exit and then calls `onExited`. */
  closing?: boolean;
  onExited?: () => void;
  hero?: PhoneViewerHero;
  /** A small cached copy shown under each picture until it is decoded. */
  thumbUrl?: (file: ViewerFile) => string;
  /** Absent where the file can't be saved, as in the offline view. */
  onDownload?: (file: ViewerFile) => void;
  /** Absent while this phone may not change favorites. */
  onFavorite?: (file: ViewerFile, on: boolean) => void;
  /** Absent while this phone may not delete files; present, the toolbar offers Delete after a confirmation. */
  onDelete?: (file: ViewerFile) => void;
}

/**
 * Swipe sideways for the previous or next file, up for details, down to close. A tap hides the bars on a photo
 * and plays or pauses a video.
 */
export function PhoneViewer({
  files,
  index,
  media,
  favorites,
  onIndex,
  onClose,
  closing = false,
  onExited,
  hero,
  thumbUrl,
  onDownload,
  onFavorite,
  onDelete,
}: PhoneViewerProps) {
  const file = files[index];
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const filmRef = useRef<HTMLDivElement>(null);
  const filmInnerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const activeMediaRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const swipe = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    baseX: number;
    lastX: number;
    lastY: number;
    caught: boolean;
    axis: "x" | "y" | null;
    tracker: VelocityTracker;
  } | null>(null);
  const pinch = useRef<ZoomPinch | null>(null);
  const pan = useRef<{ pointerId: number; startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null>(
    null,
  );
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClick = useRef(false);
  const group = useRef({ x: 0, y: 0, scale: 1 });
  const settle = useRef<{
    animation: Animation | null;
    delta: number;
    to: number;
    duration: number;
    velocity: number;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const pendingCommit = useRef<{ targetIndex: number; shift: number } | null>(null);
  const closeStart = useRef<string | undefined>(undefined);
  const mounted = useRef(false);
  const filmLefts = useRef(new Map<string, number>());

  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  const [activeVideo, setActiveVideo] = useState<HTMLVideoElement | null>(null);
  const [bars, setBars] = useState(true);
  const [details, setDetails] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [menu, setMenu] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [, setScale] = useState(1);
  const prefs = useVideoPrefs();
  const fullscreen = useIsFullscreen();
  const { flash, skip } = useSkipFlash();
  const zoom = useZoom({ stage: stageRef, media: () => activeMediaRef.current, onScale: setScale });

  useVideoSettings(activeVideo, { speed, volume: prefs.volume, muted: prefs.muted });
  useBackLayer(details, () => setDetails(false));

  const indexRef = useRef(index);
  indexRef.current = index;
  const closingRef = useRef(closing);
  closingRef.current = closing;
  const heroRef = useRef(hero);
  heroRef.current = hero;
  const fileRef = useRef(file);
  fileRef.current = file;

  const transition = useViewerTransition({
    root: dialogRef,
    stage: stageRef,
    backdrop: backdropRef,
    bars: [
      { ref: headerRef, from: -1 },
      { ref: filmRef, from: 1 },
      { ref: toolbarRef, from: 1 },
      { ref: controlsRef, from: 1 },
    ],
    getOpenTarget: () => {
      const shown = fileRef.current;
      return shown ? (heroRef.current?.open(shown) ?? null) : null;
    },
    getCloseTarget: async () => {
      const shown = fileRef.current;
      return shown ? ((await heroRef.current?.close(shown)) ?? null) : null;
    },
    ready: size !== null,
  });

  const exitViewer = transition.exit;

  const setActiveMedia = useCallback((node: HTMLImageElement | HTMLVideoElement | null) => {
    if (!node) return;
    activeMediaRef.current = node;
    setActiveVideo(node instanceof HTMLVideoElement ? node : null);
  }, []);

  const cancelTap = useCallback(() => {
    if (tapTimer.current) {
      clearTimeout(tapTimer.current);
      tapTimer.current = null;
    }
  }, []);

  const show = useCallback(
    (next: number) => {
      // A settle that ends after the viewer was closed must not open it again.
      if (!mounted.current || closingRef.current || next < 0 || next >= files.length) return;
      setSize(null);
      zoom.discard();
      lastTap.current = null;
      cancelTap();
      activeMediaRef.current = null;
      setActiveVideo(null);
      onIndex(next);
    },
    [files.length, onIndex, zoom, cancelTap],
  );

  const paintGroup = useCallback(() => {
    const element = groupRef.current;
    if (!element) return;
    const { x, y, scale: s } = group.current;
    element.style.transform = x === 0 && y === 0 && s === 1 ? "" : `translate3d(${x}px, ${y}px, 0) scale(${s})`;
  }, []);

  const paintBackdrop = useCallback((opacity: number) => {
    if (backdropRef.current) backdropRef.current.style.opacity = opacity >= 1 ? "" : String(opacity);
  }, []);

  const slideStep = useCallback(
    () => (stageRef.current?.clientWidth || window.innerWidth) + SWIPE_GAP,
    [],
  );

  const settledSwipe = useCallback(() => {
    const running = settle.current;
    if (running?.timer) clearTimeout(running.timer);
    settle.current = null;
    const before = pendingCommit.current?.targetIndex ?? indexRef.current;
    pendingCommit.current = null;
    group.current = { x: 0, y: 0, scale: 1 };
    const delta = running?.delta ?? 0;
    if (delta === 0) {
      paintGroup();
      return;
    }
    show(before + delta);
    // If the parent kept the file, the offset must not stay behind.
    setTimeout(() => {
      if (indexRef.current === before) paintGroup();
    }, 150);
  }, [paintGroup, show]);

  // The group keeps its sideways offset until the new file is the one on screen, so no frame shows the old one back.
  // When a rapid swipe commits the previous slide mid-flight, rebase the active drag or settle into the new slide's frame.
  useLayoutEffect(() => {
    const pending = pendingCommit.current;
    if (pending && pending.targetIndex === index) {
      pendingCommit.current = null;
      const shift = pending.shift;
      group.current = { x: group.current.x + shift, y: group.current.y, scale: group.current.scale };
      if (swipe.current) swipe.current.baseX += shift;
      const running = settle.current;
      if (running) {
        const element = groupRef.current;
        const visual = element ? new DOMMatrix(getComputedStyle(element).transform).e : group.current.x - shift;
        const elapsed = Number(running.animation?.currentTime ?? 0);
        const remaining = Math.max(80, Math.round(running.duration - elapsed));
        const nextFrom = visual + shift;
        const nextTo = running.to + shift;
        running.animation?.cancel();
        if (running.timer) clearTimeout(running.timer);
        group.current = { x: nextTo, y: 0, scale: 1 };
        paintGroup();
        const animation = element
          ? animate(
              element,
              [{ transform: `translate3d(${nextFrom}px, 0, 0)` }, { transform: `translate3d(${nextTo}px, 0, 0)` }],
              { duration: remaining, easing: settleEasing(nextTo - nextFrom, running.velocity, remaining) },
            )
          : null;
        const state = { animation, delta: running.delta, to: nextTo, duration: remaining, velocity: running.velocity, timer: null };
        settle.current = state;
        if (!animation) {
          settledSwipe();
        } else {
          void finishedOf(animation, remaining + 300).then(() => {
            if (settle.current === state) settledSwipe();
          });
        }
        return;
      }
      paintGroup();
      return;
    }
    pendingCommit.current = null;
    group.current = { x: 0, y: 0, scale: 1 };
    paintGroup();
  }, [index, paintGroup, settledSwipe]);

  const settleGroup = useCallback(
    (toX: number, velocity: number, delta: number) => {
      const element = groupRef.current;
      if (!element) return;
      const from = group.current.x;
      const distance = toX - from;
      const duration = settleDuration(distance, velocity);
      group.current = { x: toX, y: 0, scale: 1 };
      paintGroup();
      const animation = animate(
        element,
        [{ transform: `translate3d(${from}px, 0, 0)` }, { transform: `translate3d(${toX}px, 0, 0)` }],
        { duration, easing: settleEasing(distance, velocity, duration) },
      );
      const state = { animation, delta, to: toX, duration, velocity, timer: null as ReturnType<typeof setTimeout> | null };
      settle.current = state;
      if (!animation) {
        settledSwipe();
        return;
      }
      void finishedOf(animation, duration + 300).then(() => {
        if (settle.current === state) settledSwipe();
      });
    },
    [paintGroup, settledSwipe],
  );

  const grabSettle = useCallback(() => {
    const running = settle.current;
    const element = groupRef.current;
    if (!running || !element) return;
    const current = new DOMMatrix(getComputedStyle(element).transform).e;
    running.animation?.cancel();
    if (running.timer) clearTimeout(running.timer);
    settle.current = null;
    group.current = { x: current, y: 0, scale: 1 };
    paintGroup();
    // Commit an in-flight slide change right away so rapid consecutive swipes keep advancing instead of rubberbanding.
    if (running.delta !== 0) {
      const baseIndex = pendingCommit.current?.targetIndex ?? indexRef.current;
      const nextIndex = baseIndex + running.delta;
      if (nextIndex >= 0 && nextIndex < files.length) {
        const shift = (pendingCommit.current?.shift ?? 0) + running.delta * slideStep();
        pendingCommit.current = { targetIndex: nextIndex, shift };
        show(nextIndex);
      }
    }
  }, [files.length, paintGroup, show, slideStep]);

  useEffect(() => {
    mounted.current = true;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      mounted.current = false;
      document.body.style.overflow = previous;
      if (tapTimer.current) clearTimeout(tapTimer.current);
      settle.current?.animation?.cancel();
      settle.current = null;
    };
  }, []);

  // Leaving fullscreen, or closing the viewer inside it, gives the screen its rotation back.
  useEffect(() => {
    if (!fullscreen) releaseOrientation();
  }, [fullscreen]);
  useEffect(() => releaseOrientation, []);

  useEffect(() => {
    if (!closing) return;
    cancelTap();
    zoom.reset(false);
    void exitViewer(closeStart.current).then(() => onExited?.());
  }, [closing, onExited, exitViewer, zoom, cancelTap]);

  const requestClose = useCallback(
    (startTransform?: string) => {
      if (closingRef.current) return;
      closeStart.current = startTransform;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      onClose();
    },
    [onClose],
  );

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.target instanceof HTMLInputElement || closingRef.current) return;
      if (event.key === "ArrowLeft") show(indexRef.current - 1);
      else if (event.key === "ArrowRight") show(indexRef.current + 1);
      else if (event.key === "Escape") requestClose();
      else if (event.key === "+" || event.key === "=") zoom.zoomBy(1.5);
      else if (event.key === "-") zoom.zoomBy(1 / 1.5);
      else if (event.key === "0") zoom.reset(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show, requestClose, zoom]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    function onTouchMove(event: TouchEvent) {
      if (swipe.current?.axis || pointers.current.size > 1 || zoom.view().scale > 1.01) event.preventDefault();
    }
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => element.removeEventListener("touchmove", onTouchMove);
  }, [zoom]);

  async function toggleFullscreen() {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    try {
      await dialogRef.current?.requestFullscreen();
    } catch {
      return;
    }
    // Native video fullscreen turns a wide video sideways by itself; the viewer's own fullscreen has to ask for that.
    if (activeVideo && activeVideo.videoWidth > activeVideo.videoHeight) {
      try {
        await (screen.orientation as ScreenOrientation & { lock?: (orientation: "landscape") => Promise<void> }).lock?.(
          "landscape",
        );
      } catch {
        // Refused (desktop, or the phone's rotation is locked): stay as is.
      }
    }
  }

  // A fullscreen video gets the whole screen: only the picture and its control bar stay.
  const immersive = fullscreen && files[index]?.item.kind === "video";
  const idle = useIdleReveal(immersive);

  function scheduleTap() {
    cancelTap();
    tapTimer.current = setTimeout(() => {
      tapTimer.current = null;
      const element = activeMediaRef.current;
      if (element instanceof HTMLVideoElement) {
        if (element.paused) void element.play().catch(() => {});
        else element.pause();
        return;
      }
      setDetails(false);
      setBars((on) => !on);
    }, TAP_MS);
  }

  // The second tap of a double tap is spent on the double tap; a tap that stays alone acts on its own.
  function registerTap(x: number, y: number) {
    const now = performance.now();
    const previous = lastTap.current;
    if (previous && now - previous.time < DOUBLE_TAP_MS && Math.hypot(x - previous.x, y - previous.y) < 28) {
      lastTap.current = null;
      suppressClick.current = true;
      cancelTap();
      handleDoubleTap(x, y);
    } else {
      lastTap.current = { time: now, x, y };
      scheduleTap();
    }
  }

  function handleDoubleTap(clientX: number, clientY: number) {
    const stage = stageRef.current;
    const element = activeMediaRef.current;
    if (element instanceof HTMLVideoElement) {
      // A video never zooms on double tap: the outer thirds skip, the middle does nothing.
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const region = tapRegion(clientX, rect.left, rect.width);
      if (region !== "middle") skip(element, region === "back" ? -SKIP_SECONDS : SKIP_SECONDS);
      return;
    }
    if (zoom.view().scale > 1.01) {
      zoom.reset(true);
      return;
    }
    if (!stage || !element) return;
    const rect = stage.getBoundingClientRect();
    const targetScale = doubleTapScale(element.naturalWidth, element.clientWidth, 2.5);
    zoom.animateTo(
      zoomAt(
        FIT_VIEW,
        targetScale,
        clientX - rect.left - rect.width / 2,
        clientY - rect.top - rect.height / 2,
        { stageWidth: stage.clientWidth, stageHeight: stage.clientHeight, mediaWidth: element.clientWidth, mediaHeight: element.clientHeight },
      ),
    );
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (closingRef.current) return;
    if (event.target instanceof HTMLElement && event.target.closest("button")) return;
    if (pointers.current.size === 0) suppressClick.current = false;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    zoom.grab();

    if (pointers.current.size === 2 && stageRef.current) {
      swipe.current = null;
      pan.current = null;
      const [a, b] = [...pointers.current.values()];
      const rect = stageRef.current.getBoundingClientRect();
      pinch.current = {
        startDistance: Math.hypot(a!.x - b!.x, a!.y - b!.y),
        startPx: (a!.x + b!.x) / 2 - rect.left - rect.width / 2,
        startPy: (a!.y + b!.y) / 2 - rect.top - rect.height / 2,
        startView: zoom.view(),
      };
      suppressClick.current = true;
      return;
    }

    if (pointers.current.size > 2) return;

    grabSettle();

    if (zoom.view().scale > 1.01) {
      pan.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
      };
      return;
    }

    // Event times, not handler times: a frame stalled by a decode must not read as a finger that stopped.
    const tracker = new VelocityTracker();
    tracker.push(0, 0, event.timeStamp);
    const caught = group.current.x !== 0 || pendingCommit.current !== null;
    swipe.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: group.current.x,
      lastX: 0,
      lastY: 0,
      caught,
      axis: caught ? "x" : null,
      tracker,
    };
    if (caught) suppressClick.current = true;
  }

  function applyHorizontalDrag(baseX: number, dx: number, width: number): void {
    const effectiveIndex = pendingCommit.current?.targetIndex ?? index;
    const effectiveShift = pendingCommit.current?.shift ?? 0;
    const effectiveRaw = baseX + dx + effectiveShift;
    const atStart = effectiveIndex === 0 && effectiveRaw > 0;
    const atEnd = effectiveIndex === files.length - 1 && effectiveRaw < 0;
    const shown = atStart || atEnd ? rubberBand(effectiveRaw, width) : effectiveRaw;
    group.current = { x: shown - effectiveShift, y: 0, scale: 1 };
    paintGroup();
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.current.size >= 2 && pinch.current && stageRef.current) {
      const [a, b] = [...pointers.current.values()];
      const rect = stageRef.current.getBoundingClientRect();
      zoom.pinch(
        pinch.current,
        Math.hypot(a!.x - b!.x, a!.y - b!.y),
        (a!.x + b!.x) / 2 - rect.left - rect.width / 2,
        (a!.y + b!.y) / 2 - rect.top - rect.height / 2,
      );
      return;
    }

    const activePan = pan.current;
    if (activePan && event.pointerId === activePan.pointerId) {
      const dx = event.clientX - activePan.lastX;
      const dy = event.clientY - activePan.lastY;
      activePan.lastX = event.clientX;
      activePan.lastY = event.clientY;
      if (Math.hypot(event.clientX - activePan.startX, event.clientY - activePan.startY) > DRAG_THRESHOLD) {
        activePan.moved = true;
        suppressClick.current = true;
      }
      zoom.pan(dx, dy, performance.now());
      return;
    }

    const current = swipe.current;
    if (!current || event.pointerId !== current.pointerId) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (current.axis === null) {
      if (Math.hypot(dx, dy) < 8) return;
      current.axis = Math.abs(dy) > Math.abs(dx) ? "y" : "x";
      suppressClick.current = true;
    }
    try {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
    } catch {
      // Synthetic pointer events in tests may not have an active browser pointer to capture.
    }
    current.lastX = dx;
    current.lastY = dy;
    current.tracker.push(dx, dy, event.timeStamp);
    const height = stageRef.current?.clientHeight || window.innerHeight;
    if (current.axis === "y") {
      if (dy > 0) {
        const progress = clamp(dy / (height * 0.5), 0, 1);
        group.current = { x: dx, y: dy, scale: 1 - (1 - DISMISS_MIN_SCALE) * progress };
        paintBackdrop(1 - progress * 0.9);
      } else {
        group.current = { x: 0, y: dy * 0.25, scale: 1 };
      }
      paintGroup();
      return;
    }
    const width = stageRef.current?.clientWidth || window.innerWidth;
    applyHorizontalDrag(current.baseX, dx, width);
  }

  function restGroup() {
    const element = groupRef.current;
    const { x, y, scale: s } = group.current;
    group.current = { x: 0, y: 0, scale: 1 };
    paintGroup();
    const dim = backdropRef.current;
    const dimFrom = dim ? Number.parseFloat(getComputedStyle(dim).opacity) : 1;
    paintBackdrop(1);
    const spring = springCurve(SPRINGS.release);
    if (element) {
      animate(
        element,
        [{ transform: `translate3d(${x}px, ${y}px, 0) scale(${s})` }, { transform: "translate3d(0, 0, 0) scale(1)" }],
        { duration: spring.duration, easing: spring.easing },
      );
    }
    if (dim) animate(dim, [{ opacity: dimFrom }, { opacity: 1 }], { duration: DURATION.base, easing: "linear" });
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const isCancel = event.type === "pointercancel";
    if (!pointers.current.delete(event.pointerId)) return;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore synthetic events without capture.
    }

    if (pinch.current) {
      if (pointers.current.size < 2) {
        pinch.current = null;
        if (pointers.current.size === 1) {
          const [id, at] = [...pointers.current.entries()][0]!;
          pan.current = { pointerId: id, startX: at.x, startY: at.y, lastX: at.x, lastY: at.y, moved: true };
        } else {
          zoom.release(performance.now(), false);
        }
      }
      return;
    }

    const activePan = pan.current;
    if (activePan && event.pointerId === activePan.pointerId) {
      pan.current = null;
      zoom.release(performance.now());
      if (!isCancel && !activePan.moved) registerTap(event.clientX, event.clientY);
      return;
    }

    const current = swipe.current;
    if (!current || event.pointerId !== current.pointerId) return;
    swipe.current = null;
    const now = event.timeStamp;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!isCancel && (dx !== current.lastX || dy !== current.lastY)) {
      current.tracker.push(dx, dy, now);
    }
    const velocity = current.tracker.velocity(now);
    const width = stageRef.current?.clientWidth || window.innerWidth;

    if (current.axis === null && !isCancel && Math.hypot(dx, dy) > 8) {
      current.axis = Math.abs(dy) > Math.abs(dx) ? "y" : "x";
      suppressClick.current = true;
      if (current.axis === "x") applyHorizontalDrag(current.baseX, dx, width);
    } else if (current.axis === "x" && !isCancel && dx !== current.lastX) {
      applyHorizontalDrag(current.baseX, dx, width);
    }

    if (current.axis !== "x") {
      if (isCancel) {
        restGroup();
        return;
      }
      if (current.axis === null) {
        group.current = { x: 0, y: 0, scale: 1 };
        paintGroup();
        if (Math.hypot(dx, dy) <= 8) registerTap(event.clientX, event.clientY);
        return;
      }
      if (dy <= -VERTICAL_SWIPE) {
        group.current = { x: 0, y: 0, scale: 1 };
        paintGroup();
        // Details would take the control bar, the only way out of fullscreen on a phone.
        if (immersive) return;
        setBars(true);
        setDetails(true);
      } else if (dy >= DISMISS_DISTANCE || (dy >= VERTICAL_SWIPE && velocity.y >= DISMISS_VELOCITY)) {
        if (details) {
          setDetails(false);
          restGroup();
        } else {
          const { x, y, scale: s } = group.current;
          requestClose(`translate3d(${x}px, ${y}px, 0) scale(${s})`);
        }
      } else {
        restGroup();
      }
      return;
    }

    const effectiveIndex = pendingCommit.current?.targetIndex ?? index;
    const effectiveShift = pendingCommit.current?.shift ?? 0;
    const effectiveOffset = group.current.x + effectiveShift;
    const fastFlick = !isCancel && Math.abs(velocity.x) > 0.28 && Math.abs(dx) > 12;
    const threshold = current.caught ? width * 0.5 : Math.min(90, width * 0.22);
    const farEnough = !isCancel && Math.abs(effectiveOffset) > threshold;
    let delta = 0;
    if (fastFlick) {
      if (velocity.x < 0 && effectiveIndex < files.length - 1) delta = 1;
      else if (velocity.x > 0 && effectiveIndex > 0) delta = -1;
    } else if (farEnough) {
      if (effectiveOffset < 0 && effectiveIndex < files.length - 1) delta = 1;
      else if (effectiveOffset > 0 && effectiveIndex > 0) delta = -1;
    }

    const effectiveTarget = delta === 0 ? 0 : -delta * (width + SWIPE_GAP);
    const target = effectiveTarget - effectiveShift;
    const toward = Math.sign(effectiveTarget - effectiveOffset);
    settleGroup(target, Math.max(0, velocity.x * toward), delta);
  }

  const favorite = file ? favorites.has(fileIdOf(file.account, file.postKey)) : false;
  const starPop = useJustOn(favorite);
  const filmIndex = Math.max(0, index - FILMSTRIP_REACH);

  useLayoutEffect(() => {
    const inner = filmInnerRef.current;
    if (!inner) return;
    const lefts = new Map<string, number>();
    for (const node of inner.querySelectorAll<HTMLElement>("[data-film-id]")) {
      lefts.set(node.dataset.filmId!, node.getBoundingClientRect().left);
    }
    const before = filmLefts.current;
    filmLefts.current = lefts;
    for (const [id, left] of lefts) {
      const was = before.get(id);
      if (was === undefined || Math.abs(was - left) < 0.5) continue;
      const spring = springCurve(SPRINGS.release);
      animate(inner, [{ transform: `translate3d(${was - left}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }], {
        duration: spring.duration,
        easing: spring.easing,
      });
      break;
    }
  }, [index, details]);

  if (!file) return null;
  const title = viewerTitle(file);
  const video = file.item.kind === "video";
  const chrome = (shift: "up" | "down") =>
    cn(
      "transition-[opacity,translate] duration-200 ease-out",
      !bars && "pointer-events-none opacity-0",
      !bars && (shift === "up" ? "-translate-y-2" : "translate-y-2"),
    );
  const slides = [-1, 0, 1].flatMap((offset) => {
    const slide = files[index + offset];
    return slide ? [{ offset, slide }] : [];
  });
  const film = files.slice(filmIndex, index + FILMSTRIP_REACH + 1);
  const shift = Math.round(Math.max(0, sheetHeight - FILMSTRIP_HEIGHT) / 2);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${file.item.name}, ${index + 1} of ${files.length}`}
      onPointerMoveCapture={immersive ? idle.reveal : undefined}
      onPointerDownCapture={immersive ? idle.reveal : undefined}
      className="fixed inset-0 z-40 flex flex-col text-on-stage outline-none [--focus:var(--color-on-stage)]"
    >
      <div ref={backdropRef} aria-hidden="true" data-testid="viewer-backdrop" className="absolute inset-0 -z-10 bg-stage" />
      {immersive ? null : (
        <div
          ref={headerRef}
          className={cn("grid min-h-14 grid-cols-[2.75rem_1fr_2.75rem] items-center px-1 pt-[env(safe-area-inset-top)]", chrome("up"))}
        >
          <button type="button" aria-label="Close" onClick={() => requestClose()} className={ICON_BUTTON}>
            <BackIcon className="size-6" />
          </button>
          <span className="flex flex-col items-center leading-4.5" aria-live="polite">
            <span className="text-body font-semibold">{title.day}</span>
            <span className="text-small opacity-70 tabular-nums">{title.sub}</span>
          </span>
          {video ? (
            <button type="button" aria-label="Video options" onClick={() => setMenu(true)} className={ICON_BUTTON}>
              <MoreIcon className="size-6" strokeWidth={3} />
            </button>
          ) : null}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <SkipFlash flash={flash} />
        <div
          ref={stageRef}
          data-testid="viewer-stage"
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onClickCapture={(event) => {
            if (suppressClick.current) {
              event.preventDefault();
              event.stopPropagation();
              suppressClick.current = false;
            }
          }}
          style={{ touchAction: "none" }}
        >
          <div
            className="size-full transition-transform duration-250 ease-out"
            style={{ transform: shift > 0 ? `translate3d(0, ${-shift}px, 0)` : undefined }}
          >
            <div ref={groupRef} className="relative size-full">
              {slides.map(({ offset, slide }) => {
                const active = offset === 0;
                return (
                  <div
                    key={slide.id}
                    style={{
                      transform: `translate3d(calc(${offset * 100}% + ${offset * SWIPE_GAP}px), 0, 0)`,
                      visibility: transition.mediaHidden && active ? "hidden" : undefined,
                    }}
                    className="absolute inset-0 flex touch-none items-center justify-center"
                  >
                    <ViewerSlide
                      file={slide}
                      media={media}
                      thumb={thumbUrl?.(slide)}
                      active={active}
                      autoplay={prefs.autoplay}
                      loop={loop}
                      muted={prefs.muted}
                      onMediaNode={active ? setActiveMedia : undefined}
                      onSize={setSize}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>

      </div>

      {/* Bars hidden on a photo must not hide these in fullscreen: they hold the only way out. */}
      {video && activeVideo && !details ? (
        // Fullscreen lays the bar over the picture and fades it out when idle, so the video never resizes.
        <div
          ref={controlsRef}
          {...(immersive ? idle.holdProps : {})}
          className={
            immersive
              ? cn(
                  "absolute inset-x-0 bottom-0 z-20 bg-stage/85 pb-[env(safe-area-inset-bottom)] transition-opacity duration-150",
                  !idle.visible && "pointer-events-none opacity-0",
                )
              : chrome("down")
          }
        >
          <VideoControls
            video={activeVideo}
            prefs={prefs}
            speed={speed}
            onSpeedChange={setSpeed}
            onSkip={(delta) => skip(activeVideo, delta)}
            onFullscreen={() => void toggleFullscreen()}
            fullscreen={fullscreen}
          />
        </div>
      ) : null}

      {immersive ? null : (
        <>
          <div ref={filmRef} className={cn("overflow-hidden py-2", chrome("down"))}>
            <div ref={filmInnerRef} className="flex justify-center gap-0.5">
              {film.map((entry, offset) => {
                const at = filmIndex + offset;
                const current = at === index;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    data-film-id={entry.id}
                    aria-label={`File ${at + 1}`}
                    aria-current={current ? "true" : undefined}
                    onClick={() => show(at)}
                    className={cn(
                      "relative h-11 flex-none overflow-hidden rounded-sm p-0 transition-opacity duration-200",
                      current ? "mx-1.5 w-10 outline-2 outline-on-stage" : "w-6.5 opacity-55",
                    )}
                  >
                    <media.Thumb account={entry.account} item={entry.item} />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="relative h-0 flex-none">
            <PhoneSheet
              open={details}
              onClose={() => setDetails(false)}
              onHeight={setSheetHeight}
              scrim={false}
              position="absolute inset-x-0 bottom-0 z-20"
              role="region"
              aria-label="Details"
            >
              <ViewerDetails file={file} size={size} />
            </PhoneSheet>
          </div>
          <div
            ref={toolbarRef}
            role="toolbar"
            aria-label="File actions"
            className={cn("relative flex justify-between px-6 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))]", chrome("down"))}
          >
            <button type="button" aria-label="Download" disabled={!onDownload} onClick={() => onDownload?.(file)} className={ICON_BUTTON}>
              <DownloadIcon className="size-6" />
            </button>
            <button
              type="button"
              aria-label="Favorite"
              aria-pressed={favorite}
              disabled={!onFavorite}
              onClick={() => onFavorite?.(file, !favorite)}
              className={ICON_BUTTON}
            >
              <StarIcon className={cn("size-6", favorite && "fill-current", starPop && "motion-pop-in")} />
            </button>
            <button type="button" aria-label="Details" aria-pressed={details} onClick={() => setDetails((on) => !on)} className={ICON_BUTTON}>
              <InfoIcon className="size-6" />
            </button>
            {onDelete ? (
              <button type="button" aria-label="Delete" onClick={() => setConfirmDelete(true)} className={ICON_BUTTON}>
                <TrashIcon className="size-6" />
              </button>
            ) : null}
          </div>
        </>
      )}

      {menu ? (
        <PhoneMenu
          label="Video options"
          onClose={() => setMenu(false)}
          groups={[
            {
              title: "Video",
              items: [
                { label: "Loop", on: loop, press: () => setLoop((on) => !on) },
                { label: "Autoplay", on: prefs.autoplay, press: () => updateVideoPrefs({ autoplay: !prefs.autoplay }) },
              ],
            },
          ]}
        />
      ) : null}

      {confirmDelete && onDelete ? (
        <PhoneConfirm
          title="Delete this file?"
          body="It goes to the Recycle Bin on the PC, so you can restore it there. A later update won't download it again."
          action="Delete"
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => onDelete(file)}
        />
      ) : null}

      {transition.overlay}
    </div>
  );
}
