"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { CheckIcon, CloudIcon, PlayIcon, StackIcon, StarIcon } from "@/components/icons";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { mediaUrl } from "@/lib/media-url";
import { formatDuration } from "@grabberx/shared/lib/post-info";
import { useJustOn } from "@/components/gallery/use-just-on";
import type { MediaFile } from "@grabberx/shared/lib/media-types";
import { cn } from "@/lib/cn";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";

export interface ThumbnailProps {
  file: GalleryItem;
  account: string;
  index: number;
  /** The tile's box in the grid, from its corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The one tile in the grid that takes Tab. */
  active: boolean;
  selecting: boolean;
  selected: boolean;
  /** Files in the post; more than one draws the stack badge. */
  count: number;
  /** Length from the media index, when a browser has reported it before. */
  duration?: number;
  /** In Singles: where the file came from, for those who can't see its section's title. */
  website?: string;
  /** Says whose file it is, where the files of many accounts stand together. */
  named?: boolean;
  /** How far a partly watched video got, 0 to 1. */
  progress?: number;
  favorite: boolean;
  onPress: (index: number, event: ReactMouseEvent) => void;
  onActivate: (index: number) => void;
  onMenu: (index: number, event: ReactMouseEvent) => void;
  onToggleFavorite: (index: number) => void;
}

/** The same version string the media route puts in its etag, so a thumbnail URL changes only with the file. */
export function versionOf(file: Pick<MediaFile, "size" | "mtimeMs">): string {
  return `${file.size.toString(16)}-${Math.floor(file.mtimeMs).toString(16)}`;
}

export { mediaUrl };

/** The file itself under a URL the browser may keep, so a preloaded picture is shown without asking again. */
export function viewUrl(account: string, item: Pick<GalleryItem, "path" | "size" | "mtimeMs">): string {
  return mediaUrl(account, "", item.path, undefined, versionOf(item));
}

const POSTER_WIDTH = 480;

/** Draws the loaded frame and sends it, with the length, so the next visit shows a cached poster. */
function sendPoster(video: HTMLVideoElement, account: string, relative: string, onCaptured?: (blob: Blob) => void) {
  const params = new URLSearchParams({ account, path: relative, duration: String(video.duration || 0) });
  const send = (body: Blob | null) => {
    if (body) onCaptured?.(body);
    void fetch(`/api/media/poster?${params.toString()}`, { method: "POST", body: body ?? new Blob() }).catch(() => {});
  };
  if (!video.videoWidth || !video.videoHeight) return send(null);
  const scale = Math.min(1, POSTER_WIDTH / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  if (!context) return send(null);
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  canvas.toBlob(send, "image/webp", 0.8);
}

function VideoFallback({
  source,
  relative,
  account,
  onDuration,
}: {
  source: string;
  relative: string;
  account: string;
  onDuration: (seconds: number) => void;
}) {
  const sent = useRef(false);
  const mounted = useRef(true);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(
    () => () => {
      if (posterUrl) URL.revokeObjectURL(posterUrl);
    },
    [posterUrl],
  );

  // Once the first frame is captured, swap to a lightweight <img> so Chromium immediately frees the video decoder.
  if (posterUrl) {
    // eslint-disable-next-line @next/next/no-img-element -- local blob poster captured from this video
    return <img src={posterUrl} alt="" decoding="async" draggable={false} className="pointer-events-none size-full object-cover" />;
  }

  return (
    <video
      src={`${source}#t=0.1`}
      preload="metadata"
      muted
      playsInline
      tabIndex={-1}
      aria-hidden="true"
      onLoadedMetadata={(event) => {
        if (event.currentTarget.currentTime === 0) event.currentTarget.currentTime = 0.1;
        onDuration(event.currentTarget.duration);
      }}
      onLoadedData={(event) => {
        if (sent.current) return;
        sent.current = true;
        const element = event.currentTarget;
        // The #t=0.1 seek lands a moment after loadeddata; draw once the frame is there.
        const capture = () =>
          sendPoster(element, account, relative, (blob) => {
            if (mounted.current) setPosterUrl(URL.createObjectURL(blob));
            element.removeAttribute("src");
            element.load();
          });
        if (element.seeking) element.addEventListener("seeked", capture, { once: true });
        else capture();
      }}
      className="pointer-events-none size-full object-cover"
    />
  );
}

const BADGE =
  "pointer-events-none absolute flex items-center gap-1 rounded-sm bg-stage/80 px-1.5 py-0.5 text-small text-on-stage tabular-nums";

/**
 * One tile: a button named after the post's first file, with its badges and the favorite star beside it.
 * Images and videos both show a cached 480 px WebP with a URL that changes only with the file, so a revisited
 * account paints from the browser cache. A video with no poster yet loads its metadata once, and that first
 * frame becomes the poster.
 */
export const Thumbnail = memo(function Thumbnail({
  file,
  account,
  index,
  x,
  y,
  width,
  height,
  active,
  selecting,
  selected,
  count,
  duration,
  website,
  named = false,
  progress,
  favorite,
  onPress,
  onActivate,
  onMenu,
  onToggleFavorite,
}: ThumbnailProps) {
  const [fallback, setFallback] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [instant, setInstant] = useState(false);
  // Read off the video itself while the media index has no length for it.
  const [measured, setMeasured] = useState<number | null>(null);
  const seconds = duration ?? measured;
  const imgRef = useRef<HTMLImageElement>(null);
  const starPop = useJustOn(favorite);
  const source = mediaUrl(account, "", file.path);
  const thumb = mediaUrl(account, "", file.path, 480, versionOf(file));
  const imgSrc = file.kind === "image" && fallback ? source : thumb;

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (!img || !img.complete) return;
    if (img.naturalWidth > 0) {
      setInstant(true);
      setLoaded(true);
    } else setFallback(true);
  }, [imgSrc]);

  return (
    <div
      data-tile-id={fileIdOf(account, file.path)}
      style={{ left: x, top: y, width, height }}
      onContextMenu={(event) => onMenu(index, event)}
      className="group absolute"
    >
      <button
        type="button"
        data-index={index}
        aria-label={website ? `${file.name}, from ${website}` : named ? `${file.name}, from ${account}` : file.name}
        title={named ? account : undefined}
        aria-pressed={selecting ? selected : undefined}
        tabIndex={active ? 0 : -1}
        onClick={(event) => onPress(index, event)}
        onFocus={() => onActivate(index)}
        className={cn(
          "relative block size-full select-none overflow-hidden rounded-sm border bg-sunken p-0 [-webkit-touch-callout:none] transition-[color,background-color,border-color,scale] duration-120 data-holding:scale-96 data-holding:duration-400 data-holding:ease-linear motion-reduce:data-holding:scale-100",
          selected ? "border-ink" : "border-line group-hover:border-ink",
        )}
      >
        <span className={cn("block size-full transition-[scale] duration-200 ease-out", selected && "scale-90")}>
        {!loaded && (file.kind === "image" || !fallback) ? (
          <span aria-hidden="true" className="motion-loading pointer-events-none absolute inset-0 bg-ink/6" />
        ) : null}
        {file.kind === "image" || !fallback ? (
          // eslint-disable-next-line @next/next/no-img-element -- thumbnails come from our own route, next/image would re-encode them
          <img
            ref={imgRef}
            src={imgSrc}
            alt=""
            decoding="async"
            draggable={false}
            onLoad={() => setLoaded(true)}
            onError={() => setFallback(true)}
            className={cn("size-full object-cover", !instant && "transition-opacity duration-120", loaded ? "opacity-100" : "opacity-0")}
          />
        ) : (
          <VideoFallback source={source} relative={file.path} account={account} onDuration={setMeasured} />
        )}
        </span>
        {selected ? (
          <span className="motion-fade-in pointer-events-none absolute inset-0 rounded-sm border-2 border-ink outline-2 -outline-offset-4 outline-paper" />
        ) : null}
      </button>
      {selecting ? (
        <span
          aria-hidden="true"
          className={cn(
            "motion-fade-in pointer-events-none absolute top-1.5 left-1.5 flex size-5 items-center justify-center rounded-sm border-[1.5px] transition-colors duration-120",
            selected ? "border-ink bg-ink text-on-ink" : "border-on-stage bg-stage/40 text-on-stage",
          )}
        >
          {selected ? <CheckIcon className="motion-pop-in size-3.5" strokeWidth={2.5} /> : null}
        </span>
      ) : file.remote ? (
        <span title="On Google Drive" className={cn(BADGE, "top-1.5 left-1.5")}>
          <CloudIcon className="size-3" />
        </span>
      ) : null}
      {count > 1 ? (
        <span title={`${count} files`} className={cn(BADGE, "top-1.5 right-1.5")}>
          <StackIcon className="size-3" />
          {count}
        </span>
      ) : null}
      {file.kind === "video" ? (
        <span className={cn(BADGE, "bottom-2 left-1.5")}>
          <PlayIcon className="size-3" fill="currentColor" />
          {seconds !== null ? formatDuration(seconds) : null}
        </span>
      ) : null}
      {file.kind === "video" && progress !== undefined ? (
        <span title="Partly watched" className="pointer-events-none absolute inset-x-px bottom-px h-[3px] bg-on-stage/40">
          <span className="block h-full bg-on-stage" style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
      ) : null}
      {selecting ? null : (
        <button
          type="button"
          aria-label={favorite ? "Remove from favorites" : "Add to favorites"}
          aria-pressed={favorite}
          tabIndex={active ? 0 : -1}
          onClick={() => onToggleFavorite(index)}
          className={cn(
            "absolute right-1 bottom-1.5 flex size-7 items-center justify-center rounded-sm bg-stage/70 text-on-stage transition-opacity duration-120",
            favorite
              ? "opacity-100"
              : "pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
          )}
        >
          <StarIcon className={cn("size-4", starPop && "motion-pop-in")} fill={favorite ? "currentColor" : "none"} />
        </button>
      )}
    </div>
  );
});
