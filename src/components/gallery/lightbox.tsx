"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { deleteFile, getFileDetails } from "@/app/library/[account]/actions";
import type { FileDetails } from "@/app/library/[account]/actions";
import { downloadFiles, showInFolder } from "@/components/gallery/file-actions";
import { Filmstrip } from "@/components/gallery/filmstrip";
import { AutoplayIcon, ExpandIcon, LoopIcon, NextIcon, PrevIcon, TrashIcon } from "@/components/gallery/gallery-icons";
import { postInfoOf } from "@/components/gallery/format";
import { resumePointFor } from "@/components/gallery/sections";
import type { ViewerFile } from "@/components/gallery/sections";
import { mediaUrl } from "@/components/gallery/thumbnail";
import { Toolbar, ToolbarButton } from "@/components/gallery/toolbar";
import { SkipFlash, VideoControls } from "@/components/gallery/video-controls";
import {
  updateVideoPrefs,
  useAutoplay,
  useIdleReveal,
  useIsFullscreen,
  useSkipFlash,
  useVideoPrefs,
  useVideoSettings,
} from "@/components/gallery/video-hooks";
import { DEFAULT_SPEED, SKIP_SECONDS, tapRegion } from "@/components/gallery/video-player";
import {
  CopyIcon,
  CrossIcon,
  DownloadIcon,
  ExternalIcon,
  FolderIcon,
  InfoIcon,
  PlayIcon,
  StarIcon,
  StopIcon,
} from "@/components/icons";
import { useContextMenu } from "@/components/context-menu";
import type { MenuEntry } from "@/components/context-menu";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import type { ResumePoint } from "@/lib/gallery";
import {
  doubleTapScale,
  FIT_VIEW,
  mediaBoundsOf,
  panZoomView,
  pinchZoomAt,
  zoomAt,
  type ZoomView,
} from "@/components/gallery/zoom";

export interface LightboxProps {
  /** Every file of the grid, in its order. */
  files: readonly ViewerFile[];
  index: number;
  /** Keyed by file id. */
  dimensions: Record<string, [number, number]>;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onDeleted: (id: string) => void;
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

export function Lightbox({
  files,
  index,
  dimensions,
  onIndexChange,
  onClose,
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

  const [view, setView] = useState<ZoomView>(FIT_VIEW);
  const [zoomAnimating, setZoomAnimating] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [details, setDetails] = useState<FileDetails | null>(null);
  const [size, setSize] = useState<[number, number] | null>(null);
  const [loop, setLoop] = useState(false);
  const prefs = useVideoPrefs();
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const fullscreen = useIsFullscreen();
  const { flash, skip } = useSkipFlash();
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [slideshow, setSlideshow] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchStart = useRef<{ distance: number; px: number; py: number; view: ZoomView } | null>(null);
  const dragOrigin = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const [resumed, setResumed] = useState(false);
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

  useVideoSettings(videoEl, { speed, volume: prefs.volume, muted: prefs.muted });
  useAutoplay(videoEl, prefs.autoplay);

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
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
      const target = opener.current;
      // The grid focuses the tile of the file last shown itself; refocusing the one that opened the viewer would undo that.
      if (target instanceof HTMLElement && target.isConnected && !target.matches("[data-index]")) {
        target.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    setView(FIT_VIEW);
    setZoomAnimating(false);
    setSize(null);
    setDetails(null);
    setConfirming(false);
    setStatus("");
    setResumed(false);
  }, [id]);

  // The delete box takes its focused button with it; without this the keyboard shortcuts would die with it.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) dialog.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  // A fullscreen video gets the whole screen: only the picture and its control bar stay.
  const immersive = fullscreen && file?.kind === "video";
  const idle = useIdleReveal(immersive);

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
      if (point && resumePointFor(point.position, element.duration)) {
        element.currentTime = point.position;
        setResumed(true);
      }
      if (!element.paused) watched = true;
    };
    const touch = () => {
      if (ready) watched = true;
    };
    const tick = () => {
      if (Date.now() - savedAt >= RESUME_SAVE_MS) save();
    };
    if (element.readyState >= 1) start();
    else element.addEventListener("loadedmetadata", start);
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
    for (const neighbour of [files[index + 1], files[index - 1]]) {
      if (neighbour?.item.kind === "image") new Image().src = mediaUrl(neighbour.account, "", neighbour.item.path);
    }
  }, [files, index]);

  const zoomBy = useCallback(
    (factor: number, px = 0, py = 0, animate = false) => {
      setZoomAnimating(animate);
      setView((current) => zoomAt(current, current.scale * factor, px, py, mediaBoundsOf(stage.current, activeMedia())));
    },
    [activeMedia],
  );

  const resetZoom = useCallback((animate = true) => {
    setZoomAnimating(animate);
    setView(FIT_VIEW);
  }, []);

  useEffect(() => {
    const element = stage.current;
    if (!element || !file) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      const rect = element!.getBoundingClientRect();
      const px = event.clientX - rect.left - rect.width / 2;
      const py = event.clientY - rect.top - rect.height / 2;
      zoomBy(Math.exp(-event.deltaY * 0.0015), px, py, false);
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [file, zoomBy, id]);

  function toggleActualSize(event: { clientX: number; clientY: number }) {
    const element = activeMedia();
    if (!element || !stage.current) return;
    if (view.scale > 1.01) {
      resetZoom(true);
      return;
    }
    const rect = stage.current.getBoundingClientRect();
    const intrinsicWidth =
      element instanceof HTMLVideoElement
        ? element.videoWidth
        : element instanceof HTMLImageElement
          ? element.naturalWidth
          : 0;
    const target = doubleTapScale(intrinsicWidth, element.clientWidth, 2);
    setZoomAnimating(true);
    setView(
      zoomAt(
        FIT_VIEW,
        target,
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2,
        mediaBoundsOf(stage.current, element),
      ),
    );
  }

  function onStageClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (file?.kind !== "video") return;
    cancelPendingClick();
    if (event.detail > 1) return;
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      const element = video.current;
      if (!element) return;
      if (element.paused) void element.play().catch(() => {});
      else element.pause();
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
    if (!file) return;
    setZoomAnimating(false);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) {
      dragOrigin.current = { x: event.clientX, y: event.clientY };
      dragged.current = false;
    }
    if (pointers.current.size === 2 && stage.current) {
      const [a, b] = [...pointers.current.values()];
      const rect = stage.current.getBoundingClientRect();
      pinchStart.current = {
        distance: Math.hypot(a!.x - b!.x, a!.y - b!.y),
        px: (a!.x + b!.x) / 2 - rect.left - rect.width / 2,
        py: (a!.y + b!.y) / 2 - rect.top - rect.height / 2,
        view,
      };
      dragged.current = true;
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2 && pinchStart.current && stage.current) {
      const [a, b] = [...pointers.current.values()];
      const rect = stage.current.getBoundingClientRect();
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const px = (a!.x + b!.x) / 2 - rect.left - rect.width / 2;
      const py = (a!.y + b!.y) / 2 - rect.top - rect.height / 2;
      const start = pinchStart.current;
      setView(
        pinchZoomAt(
          start.view,
          start.distance,
          start.px,
          start.py,
          distance,
          px,
          py,
          mediaBoundsOf(stage.current, activeMedia()),
        ),
      );
      dragged.current = true;
      return;
    }
    if (view.scale > 1.01) {
      const dx = event.clientX - previous.x;
      const dy = event.clientY - previous.y;
      if (dragOrigin.current && Math.hypot(event.clientX - dragOrigin.current.x, event.clientY - dragOrigin.current.y) > 3) {
        dragged.current = true;
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }
      setView((current) => panZoomView(current, dx, dy, mediaBoundsOf(stage.current, activeMedia())));
    }
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (pointers.current.size < 2) pinchStart.current = null;
    if (pointers.current.size === 0) dragOrigin.current = null;
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void dialog.current?.requestFullscreen?.().catch(() => {});
  }

  const go = useCallback(
    (step: number) => {
      const next = index + step;
      if (next >= 0 && next < files.length) onIndexChange(next);
    },
    [index, files.length, onIndexChange],
  );

  const jumpRandom = useCallback(() => {
    if (files.length <= 1) return;
    let next = Math.floor(Math.random() * (files.length - 1));
    if (next >= index) next += 1;
    onIndexChange(next);
  }, [files.length, index, onIndexChange]);

  // Auto-advance during slideshow (paused while zoomed, confirming delete, or viewing a video).
  useEffect(() => {
    if (!slideshow || confirming || view.scale > 1.01 || file?.kind === "video" || files.length <= 1) return;
    const timer = setTimeout(() => {
      latest.current.onIndexChange((index + 1) % files.length);
    }, SLIDESHOW_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [slideshow, confirming, view.scale, file?.kind, files.length, index]);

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
    if (immersive) idle.reveal();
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
      if (confirming) setConfirming(false);
      else if (!document.fullscreenElement) onClose();
      return;
    }
    if (confirming) return;
    const target = event.target as HTMLElement;
    const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA";
    if (typing) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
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
    } else if ((event.key === "l" || event.key === "L") && current && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      onToggleFavorite(current);
    } else if (event.key === "i" || event.key === "I") {
      event.preventDefault();
      setShowDetails((open) => !open);
    } else if (event.key === " " && file?.kind === "video" && target.tagName !== "VIDEO" && target.tagName !== "BUTTON") {
      event.preventDefault();
      const element = video.current;
      if (element) void (element.paused ? element.play() : element.pause());
    } else if ((event.key === "+" || event.key === "=") && file) {
      zoomBy(1.5, 0, 0, true);
    } else if (event.key === "-" && file) {
      zoomBy(1 / 1.5, 0, 0, true);
    } else if (event.key === "0" && file) {
      resetZoom(true);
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
    void showInFolder(account, "", file.path).then(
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
        if (!(await shell.trashItem(info.absolutePath))) {
          setStatus("The file couldn't be moved to the Recycle Bin.");
          return;
        }
        trashed = true;
      }
      const result = await deleteFile(account, relative, trashed);
      if (!result.ok) {
        setStatus(result.error);
        return;
      }
      setConfirming(false);
      deletedId.current = id;
      onDeleted(id);
    } finally {
      setBusy(false);
    }
  }

  if (!current || !file) return null;

  const favorite = isFavorite(current);
  const post = postInfoOf(file.name, current.site);
  const postDate = post?.date ?? null;
  const source = mediaUrl(account, "", file.path);
  const recycle = details?.ok ? details.recycle : false;
  const zoomed = view.scale > 1.01;
  const mediaStyle = {
    transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
    transition: zoomAnimating ? "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)" : "none",
  };

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={`${file.name}, ${index + 1} of ${files.length}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPointerMoveCapture={immersive ? idle.reveal : undefined}
      onPointerDownCapture={immersive ? idle.reveal : undefined}
      className={`fixed inset-0 z-50 flex flex-col bg-stage text-on-stage outline-none [--focus:var(--color-on-stage)] ${
        immersive && !idle.visible ? "cursor-none" : ""
      }`}
    >
      {immersive ? null : (
        <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-on-stage/20 px-2 py-1">
          <div className="flex min-w-0 items-center gap-3">
            <ToolbarButton label="Close (Esc)" onClick={onClose} className="flex-none">
              <CrossIcon />
            </ToolbarButton>
            <span className="flex-none text-label font-semibold tabular-nums" aria-live="polite">
              {index + 1} of {files.length}
            </span>
            <span className="truncate font-mono text-code text-on-stage/80">{file.name}</span>
            {current.parts > 1 ? (
              <span className="flex-none text-small text-on-stage/80 tabular-nums">
                {current.part + 1} of {current.parts} in this post
              </span>
            ) : null}
          </div>
          <Toolbar label="Viewer actions" className="ml-auto flex-wrap justify-end">
            <ToolbarButton
              label={favorite ? "Remove from favorites (L)" : "Add to favorites (L)"}
              pressed={favorite}
              onClick={() => onToggleFavorite(current)}
            >
              <StarIcon fill={favorite ? "currentColor" : "none"} />
            </ToolbarButton>
            <ToolbarButton label="Download" onClick={() => downloadFiles(account, "", [file.path])}>
              <DownloadIcon />
            </ToolbarButton>
            {file.kind === "video" ? (
              <>
                <ToolbarButton label="Loop" pressed={loop} onClick={() => setLoop((on) => !on)}>
                  <LoopIcon />
                </ToolbarButton>
                <ToolbarButton
                  label="Autoplay"
                  pressed={prefs.autoplay}
                  onClick={() => updateVideoPrefs({ autoplay: !prefs.autoplay })}
                >
                  <AutoplayIcon />
                </ToolbarButton>
              </>
            ) : null}
            {files.length > 1 ? (
              <ToolbarButton
                label={slideshow ? "Stop slideshow" : "Slideshow"}
                pressed={slideshow}
                onClick={() => setSlideshow((on) => !on)}
              >
                {slideshow ? <StopIcon /> : <PlayIcon />}
              </ToolbarButton>
            ) : null}
            <ToolbarButton label="Details (I)" pressed={showDetails} onClick={() => setShowDetails((open) => !open)}>
              <InfoIcon />
            </ToolbarButton>
            <ToolbarButton label="Show in folder" onClick={openInExplorer}>
              <FolderIcon />
            </ToolbarButton>
            <ToolbarButton label="Copy path" onClick={() => void copyPath()}>
              <CopyIcon />
            </ToolbarButton>
            <ToolbarButton label="Delete" onClick={() => setConfirming(true)}>
              <TrashIcon />
            </ToolbarButton>
            <ToolbarButton label="Fullscreen (F)" onClick={toggleFullscreen}>
              <ExpandIcon />
            </ToolbarButton>
          </Toolbar>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1">
        <SkipFlash flash={flash} />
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
              "separator",
              { label: "Delete", icon: <TrashIcon />, shortcut: "Del", danger: true, onSelect: () => setConfirming(true) },
            ]);
          }}
          style={{ touchAction: "none" }}
          className={`relative flex min-w-0 flex-1 items-center justify-center overflow-hidden ${
            zoomed ? "cursor-grab active:cursor-grabbing" : file.kind === "image" ? "cursor-zoom-in" : ""
          }`}
        >
          {file.kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element -- the original file from our own route, shown at full size
            <img
              key={id}
              ref={image}
              src={source}
              alt={file.name}
              draggable={false}
              onLoad={(event) => setSize([event.currentTarget.naturalWidth, event.currentTarget.naturalHeight])}
              style={mediaStyle}
              className="max-h-full max-w-full select-none object-contain"
            />
          ) : (
            <video
              key={id}
              ref={setVideo}
              src={source}
              playsInline
              loop={loop}
              onLoadedMetadata={(event) => setSize([event.currentTarget.videoWidth, event.currentTarget.videoHeight])}
              style={mediaStyle}
              className="max-h-full max-w-full"
            >
              <track kind="captions" />
            </video>
          )}
        </div>

        {zoomed ? (
          <button
            type="button"
            aria-label="Reset zoom"
            onClick={() => {
              resetZoom(true);
              dialog.current?.focus();
            }}
            className="absolute right-3 bottom-3 z-10 rounded-full border border-on-stage/30 bg-stage/80 px-3 py-1 text-small text-on-stage tabular-nums backdrop-blur-xs transition-colors duration-120 hover:bg-stage"
          >
            {view.scale.toFixed(1)}× · Reset
          </button>
        ) : null}

        {/* Positioned by a wrapper: the button itself is `relative`, which would win over `absolute`. */}
        <span className="absolute top-1/2 left-2 -translate-y-1/2">
          <ToolbarButton label="Previous" onClick={() => go(-1)} disabled={index === 0} className="bg-stage/60">
            <PrevIcon />
          </ToolbarButton>
        </span>
        <span className="absolute top-1/2 right-2 -translate-y-1/2">
          <ToolbarButton label="Next" onClick={() => go(1)} disabled={index === files.length - 1} className="bg-stage/60">
            <NextIcon />
          </ToolbarButton>
        </span>
        </div>

        {file.kind === "video" ? (
          // Fullscreen lays the bar over the picture so hiding it never resizes the video.
          <div
            {...(immersive ? idle.holdProps : {})}
            className={
              immersive
                ? `absolute inset-x-0 bottom-0 z-20 bg-stage/85 transition-opacity duration-150 ${
                    idle.visible ? "" : "pointer-events-none opacity-0"
                  }`
                : undefined
            }
          >
            <VideoControls
              video={videoEl}
              prefs={prefs}
              speed={speed}
              onSpeedChange={setSpeed}
              onSkip={(delta) => skip(video.current, delta)}
              onFullscreen={toggleFullscreen}
              fullscreen={fullscreen}
              onPointerDone={() => dialog.current?.focus()}
            />
          </div>
        ) : null}
        {file.kind === "video" && resumed && !immersive ? (
          <p className="m-0 flex flex-none items-center gap-3 px-4 pb-1 text-small">
            <span className="text-on-stage/80">Resumed where you left off</span>
            <button type="button" onClick={startOver} className="rounded-sm py-1 underline underline-offset-4">
              Start over
            </button>
          </p>
        ) : null}
        {files.length > 1 && !immersive ? (
          <Filmstrip
            files={files}
            index={index}
            dimensions={dimensions}
            onPick={(position) => {
              onIndexChange(position);
              // The clicked frame can leave the strip; without this the keyboard shortcuts would die with it.
              dialog.current?.focus();
            }}
          />
        ) : null}
        </div>

        {showDetails && !immersive ? (
          <aside aria-label="Details" className="w-80 flex-none overflow-y-auto border-l border-on-stage/20 p-4 text-label">
            <dl className="m-0 flex flex-col gap-3">
              <Detail
                term="Posted"
                value={postDate ? postDate.toLocaleDateString(undefined, { dateStyle: "long" }) : "Unknown"}
              />
              <Detail term="Account" value={account} mono />
              <Detail term="Dimensions" value={size ? `${size[0]} × ${size[1]}` : "…"} />
              <Detail term="Size" value={formatBytes(file.size)} />
              <Detail term="File" value={file.name} mono />
              {details?.ok ? <Detail term="Path" value={details.absolutePath} mono /> : null}
              <div>
                <dt className="text-small text-on-stage/70">Original post</dt>
                <dd className="m-0">
                  {post?.url ? (
                    <a
                      href={post.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 underline underline-offset-4"
                    >
                      {post.label}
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

        {confirming ? (
          <div className="fixed inset-0 z-10 flex items-center justify-center bg-stage/85 p-4">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="delete-title"
              aria-describedby="delete-body"
              className="w-full max-w-md rounded-lg border border-on-stage/40 bg-stage p-6"
            >
              <h2 id="delete-title" className="m-0 text-title">
                Delete {file.name}?
              </h2>
              <p id="delete-body" className="mt-2 mb-0 text-body text-on-stage/80">
                {recycle ? "It moves to the Recycle Bin." : "It is deleted for good."} grabberX still remembers it in the
                archive, so a later update will not download it again.
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <Button variant="secondary" autoFocus onClick={() => setConfirming(false)} disabled={busy}>
                  Cancel
                </Button>
                <Button variant="secondary" className="text-danger" loading={busy} onClick={() => void confirmDelete()}>
                  Delete
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* A failed action still has to be readable in fullscreen. */}
      {immersive && !status ? null : (
        <div role="status" aria-live="polite" className="min-h-6 border-t border-on-stage/20 px-4 py-1 text-small text-on-stage/80">
          {status}
        </div>
      )}
    </div>
  );
}

function Detail({ term, value, mono = false }: { term: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-small text-on-stage/70">{term}</dt>
      <dd className={`m-0 break-all ${mono ? "font-mono text-code" : ""}`}>{value}</dd>
    </div>
  );
}
