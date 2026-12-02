"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { fileIdOf } from "@/components/gallery/sections";
import type { ViewerFile } from "@/components/gallery/sections";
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
import {
  doubleTapScale,
  FIT_VIEW,
  mediaBoundsOf,
  panZoomView,
  pinchZoomAt,
  zoomAt,
  type ZoomView,
} from "@/components/gallery/zoom";
import { BackIcon, DownloadIcon, InfoIcon, MoreIcon, StarIcon } from "@/components/icons";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { ViewerDetails, viewerTitle } from "@/components/mobile/phone/viewer-info";
import { ViewerSlide } from "@/components/mobile/phone/viewer-slide";
import { cn } from "@/lib/cn";

const SWIPE_GAP = 16;
const SWIPE_MS = 240;
const DRAG_THRESHOLD = 6;
const VERTICAL_SWIPE = 60;
const DOUBLE_TAP_MS = 280;
// A lone tap acts a little after the double-tap window closes.
const TAP_MS = DOUBLE_TAP_MS + 5;
const FILMSTRIP_REACH = 8;
const ICON_BUTTON =
  "inline-flex size-11 flex-none items-center justify-center rounded-md disabled:cursor-not-allowed disabled:text-on-stage/35";

function releaseOrientation(): void {
  try {
    screen.orientation?.unlock?.();
  } catch {
    // Not every browser lets a page hold the orientation, so there is nothing to give back.
  }
}

export interface PhoneViewerProps {
  files: ViewerFile[];
  index: number;
  media: PhoneMedia;
  /** `fileIdOf(account, postKey)`. */
  favorites: ReadonlySet<string>;
  onIndex: (next: number) => void;
  onClose: () => void;
  /** Absent where the file can't be saved, as in the offline view. */
  onDownload?: (file: ViewerFile) => void;
  /** Absent while this phone may not change favorites. */
  onFavorite?: (file: ViewerFile, on: boolean) => void;
}

/**
 * Swipe sideways for the previous or next file, up for details, down to close. A tap hides the bars on a photo
 * and plays or pauses a video.
 */
export function PhoneViewer({ files, index, media, favorites, onIndex, onClose, onDownload, onFavorite }: PhoneViewerProps) {
  const file = files[index];
  const stageRef = useRef<HTMLDivElement>(null);
  const activeMediaRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const swipe = useRef<{ pointerId: number; startX: number; startY: number; startTime: number; axis: "x" | "y" | null } | null>(
    null,
  );
  const pinch = useRef<{ startDist: number; startPx: number; startPy: number; startView: ZoomView } | null>(null);
  const pan = useRef<{ pointerId: number; startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null>(
    null,
  );
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClick = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDelta = useRef(0);
  const dialogRef = useRef<HTMLDivElement>(null);

  const [dragX, setDragX] = useState(0);
  const [dragY, setDragY] = useState(0);
  const [animating, setAnimating] = useState(false);
  const [view, setView] = useState<ZoomView>(FIT_VIEW);
  const [zoomAnimating, setZoomAnimating] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  const [activeVideo, setActiveVideo] = useState<HTMLVideoElement | null>(null);
  const [bars, setBars] = useState(true);
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const prefs = useVideoPrefs();
  const fullscreen = useIsFullscreen();
  const { flash, skip } = useSkipFlash();

  useVideoSettings(activeVideo, { speed, volume: prefs.volume, muted: prefs.muted });
  useBackLayer(details, () => setDetails(false));

  const indexRef = useRef(index);
  indexRef.current = index;
  const viewRef = useRef(view);
  viewRef.current = view;

  const updateView = useCallback((next: ZoomView) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const resetZoom = useCallback(
    (animate = true) => {
      setZoomAnimating(animate);
      updateView(FIT_VIEW);
    },
    [updateView],
  );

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
      if (next < 0 || next >= files.length) return;
      setSize(null);
      setZoomAnimating(false);
      updateView(FIT_VIEW);
      lastTap.current = null;
      cancelTap();
      activeMediaRef.current = null;
      setActiveVideo(null);
      onIndex(next);
    },
    [files.length, onIndex, updateView, cancelTap],
  );

  const finalizeSwipe = useCallback(() => {
    if (settleTimer.current) {
      clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    const delta = pendingDelta.current;
    pendingDelta.current = 0;
    setAnimating(false);
    setDragX(0);
    if (delta !== 0) show(indexRef.current + delta);
  }, [show]);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
      if (settleTimer.current) clearTimeout(settleTimer.current);
      if (tapTimer.current) clearTimeout(tapTimer.current);
    };
  }, []);

  // Leaving fullscreen, or closing the viewer inside it, gives the screen its rotation back.
  useEffect(() => {
    if (!fullscreen) releaseOrientation();
  }, [fullscreen]);
  useEffect(() => releaseOrientation, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.target instanceof HTMLInputElement) return;
      const zoomBy = (factor: number) => {
        setZoomAnimating(true);
        updateView(
          zoomAt(viewRef.current, viewRef.current.scale * factor, 0, 0, mediaBoundsOf(stageRef.current, activeMediaRef.current)),
        );
      };
      if (event.key === "ArrowLeft") show(indexRef.current - 1);
      else if (event.key === "ArrowRight") show(indexRef.current + 1);
      else if (event.key === "Escape") onClose();
      else if (event.key === "+" || event.key === "=") zoomBy(1.5);
      else if (event.key === "-") zoomBy(1 / 1.5);
      else if (event.key === "0") resetZoom(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show, onClose, resetZoom, updateView]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    function onTouchMove(event: TouchEvent) {
      if (swipe.current?.axis || pointers.current.size > 1 || viewRef.current.scale > 1.01) event.preventDefault();
    }
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => element.removeEventListener("touchmove", onTouchMove);
  }, []);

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
    if (viewRef.current.scale > 1.01) {
      resetZoom(true);
      return;
    }
    if (!stage || !element) return;
    const rect = stage.getBoundingClientRect();
    const targetScale = doubleTapScale(element.naturalWidth, element.clientWidth, 2.5);
    setZoomAnimating(true);
    updateView(
      zoomAt(
        FIT_VIEW,
        targetScale,
        clientX - rect.left - rect.width / 2,
        clientY - rect.top - rect.height / 2,
        mediaBoundsOf(stage, element),
      ),
    );
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLElement && event.target.closest("button")) return;
    if (pointers.current.size === 0) suppressClick.current = false;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setZoomAnimating(false);

    if (pointers.current.size === 2 && stageRef.current) {
      swipe.current = null;
      pan.current = null;
      setDragX(0);
      setDragY(0);
      const [a, b] = [...pointers.current.values()];
      const rect = stageRef.current.getBoundingClientRect();
      pinch.current = {
        startDist: Math.hypot(a!.x - b!.x, a!.y - b!.y),
        startPx: (a!.x + b!.x) / 2 - rect.left - rect.width / 2,
        startPy: (a!.y + b!.y) / 2 - rect.top - rect.height / 2,
        startView: viewRef.current,
      };
      suppressClick.current = true;
      return;
    }

    if (pointers.current.size > 2) return;

    if (animating) finalizeSwipe();

    if (viewRef.current.scale > 1.01) {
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

    swipe.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: performance.now(),
      axis: null,
    };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.current.size >= 2 && pinch.current && stageRef.current) {
      const [a, b] = [...pointers.current.values()];
      const rect = stageRef.current.getBoundingClientRect();
      updateView(
        pinchZoomAt(
          pinch.current.startView,
          pinch.current.startDist,
          pinch.current.startPx,
          pinch.current.startPy,
          Math.hypot(a!.x - b!.x, a!.y - b!.y),
          (a!.x + b!.x) / 2 - rect.left - rect.width / 2,
          (a!.y + b!.y) / 2 - rect.top - rect.height / 2,
          mediaBoundsOf(stageRef.current, activeMediaRef.current),
        ),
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
      updateView(panZoomView(viewRef.current, dx, dy, mediaBoundsOf(stageRef.current, activeMediaRef.current)));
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
    if (current.axis === "y") {
      setDragY(dy > 0 ? dy : dy * 0.25);
      return;
    }
    const atStart = index === 0 && dx > 0;
    const atEnd = index === files.length - 1 && dx < 0;
    setDragX(atStart || atEnd ? dx * 0.25 : dx);
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const isCancel = event.type === "pointercancel";
    if (!pointers.current.delete(event.pointerId)) return;

    if (pinch.current) {
      if (pointers.current.size < 2) {
        pinch.current = null;
        if (viewRef.current.scale <= 1.04) {
          resetZoom(true);
        } else if (pointers.current.size === 1) {
          const [id, at] = [...pointers.current.entries()][0]!;
          pan.current = { pointerId: id, startX: at.x, startY: at.y, lastX: at.x, lastY: at.y, moved: true };
        }
      }
      return;
    }

    const activePan = pan.current;
    if (activePan && event.pointerId === activePan.pointerId) {
      pan.current = null;
      if (!isCancel && !activePan.moved) registerTap(event.clientX, event.clientY);
      return;
    }

    const current = swipe.current;
    if (!current || event.pointerId !== current.pointerId) return;
    swipe.current = null;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;

    if (current.axis !== "x") {
      setDragX(0);
      setDragY(0);
      if (isCancel) return;
      if (current.axis === null) {
        if (Math.hypot(dx, dy) <= 8) registerTap(event.clientX, event.clientY);
        return;
      }
      if (dy <= -VERTICAL_SWIPE) {
        // Details would take the control bar, the only way out of fullscreen on a phone.
        if (immersive) return;
        setBars(true);
        setDetails(true);
      } else if (dy >= VERTICAL_SWIPE) {
        if (details) setDetails(false);
        else onClose();
      }
      return;
    }

    const velocity = Math.abs(dx) / Math.max(1, performance.now() - current.startTime);
    const width = stageRef.current?.clientWidth || window.innerWidth;
    const passed = Math.abs(dx) > Math.min(90, width * 0.22) || (velocity > 0.35 && Math.abs(dx) > 24);
    let delta = 0;
    if (passed && dx < 0 && index < files.length - 1) delta = 1;
    else if (passed && dx > 0 && index > 0) delta = -1;

    pendingDelta.current = delta;
    setAnimating(true);
    setDragX(delta === 0 ? 0 : -delta * (width + SWIPE_GAP));
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(finalizeSwipe, SWIPE_MS + 30);
  }

  if (!file) return null;
  const title = viewerTitle(file);
  const favorite = favorites.has(fileIdOf(file.account, file.postKey));
  const video = file.item.kind === "video";
  const chrome = cn("transition-opacity duration-120", !bars && "pointer-events-none opacity-0");
  const mediaStyle: CSSProperties = {
    transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
    transition: zoomAnimating ? "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)" : "none",
  };
  const slides = [-1, 0, 1].flatMap((offset) => {
    const slide = files[index + offset];
    return slide ? [{ offset, slide }] : [];
  });
  const filmStart = Math.max(0, index - FILMSTRIP_REACH);
  const film = files.slice(filmStart, index + FILMSTRIP_REACH + 1);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${file.item.name}, ${index + 1} of ${files.length}`}
      onPointerMoveCapture={immersive ? idle.reveal : undefined}
      onPointerDownCapture={immersive ? idle.reveal : undefined}
      className="fixed inset-0 z-40 flex flex-col bg-stage text-on-stage outline-none [--focus:var(--color-on-stage)]"
    >
      {immersive ? null : (
        <div className={cn("grid min-h-14 grid-cols-[2.75rem_1fr_2.75rem] items-center px-1 pt-[env(safe-area-inset-top)]", chrome)}>
          <button type="button" aria-label="Close" onClick={onClose} className={ICON_BUTTON}>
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
            onTransitionEnd={(event) => {
              if (event.target === event.currentTarget && animating) finalizeSwipe();
            }}
            style={{
              transform: `translate3d(${dragX}px, ${dragY}px, 0)`,
              transition: animating ? `transform ${SWIPE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)` : "none",
            }}
            className="relative size-full"
          >
            {slides.map(({ offset, slide }) => {
              const active = offset === 0;
              return (
                <div
                  key={slide.id}
                  style={{ transform: `translate3d(calc(${offset * 100}% + ${offset * SWIPE_GAP}px), 0, 0)` }}
                  className="absolute inset-0 flex touch-none items-center justify-center"
                >
                  <ViewerSlide
                    file={slide}
                    media={media}
                    active={active}
                    autoplay={prefs.autoplay}
                    loop={loop}
                    muted={prefs.muted}
                    style={active ? mediaStyle : undefined}
                    onMediaNode={active ? setActiveMedia : undefined}
                    onSize={setSize}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {view.scale > 1.01 ? (
          <button
            type="button"
            aria-label="Reset zoom"
            onClick={() => resetZoom(true)}
            className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-md border border-on-stage/30 bg-stage/75 px-3 py-1 text-small tabular-nums"
          >
            {view.scale.toFixed(1)}× · Reset
          </button>
        ) : null}
      </div>

      {/* Bars hidden on a photo must not hide these in fullscreen: they hold the only way out. */}
      {video && activeVideo && !details ? (
        // Fullscreen lays the bar over the picture and fades it out when idle, so the video never resizes.
        <div
          {...(immersive ? idle.holdProps : {})}
          className={
            immersive
              ? cn(
                  "absolute inset-x-0 bottom-0 z-20 bg-stage/85 pb-[env(safe-area-inset-bottom)] transition-opacity duration-150",
                  !idle.visible && "pointer-events-none opacity-0",
                )
              : chrome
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

      {immersive ? null : details ? (
        <ViewerDetails file={file} size={size} />
      ) : (
        <div className={cn("flex justify-center gap-0.5 overflow-hidden py-2", chrome)}>
          {film.map((entry, offset) => {
            const at = filmStart + offset;
            const current = at === index;
            return (
              <button
                key={entry.id}
                type="button"
                aria-label={`File ${at + 1}`}
                aria-current={current ? "true" : undefined}
                onClick={() => show(at)}
                className={cn(
                  "relative h-11 flex-none overflow-hidden rounded-sm p-0",
                  current ? "mx-1.5 w-10 outline-2 outline-on-stage" : "w-6.5 opacity-55",
                )}
              >
                <media.Thumb account={entry.account} item={entry.item} />
              </button>
            );
          })}
        </div>
      )}

      {immersive ? null : (
        <div
          role="toolbar"
          aria-label="File actions"
          className={cn("flex justify-between px-6 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))]", chrome)}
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
            <StarIcon className={cn("size-6", favorite && "fill-current")} />
          </button>
          <button type="button" aria-label="Details" aria-pressed={details} onClick={() => setDetails((on) => !on)} className={ICON_BUTTON}>
            <InfoIcon className="size-6" />
          </button>
        </div>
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
    </div>
  );
}
