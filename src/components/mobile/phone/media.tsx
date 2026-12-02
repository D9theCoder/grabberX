"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType } from "react";
import type { ViewerFile } from "@/components/gallery/sections";
import { mediaUrl, versionOf } from "@/components/gallery/thumbnail";
import type { MediaKind } from "@/components/gallery/types";
import type { GalleryItem } from "@/lib/gallery";
import { cn } from "@/lib/cn";

export interface PhoneSourceState {
  /** Null while a stored copy is being read, or when there is none. */
  src: string | null;
  /** What `src` is: an offline video without a saved copy shows its thumbnail. */
  kind: MediaKind;
  note?: string;
}

/** Where the phone's screens get pictures from: the PC, or what the phone has stored. */
export interface PhoneMedia {
  /** Fills its parent. */
  Thumb: ComponentType<{ account: string; item: GalleryItem }>;
  useSource: (file: ViewerFile) => PhoneSourceState;
}

export function originalUrl(account: string, item: Pick<GalleryItem, "path">): string {
  return mediaUrl(account, "", item.path);
}

function PcThumb({ account, item }: { account: string; item: GalleryItem }) {
  const [broken, setBroken] = useState(false);
  const [posterMissing, setPosterMissing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [instant, setInstant] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const source = originalUrl(account, item);
  // 480 is the size the warmer pre-builds; asking for 240 would decode every thumbnail on demand.
  const thumb = mediaUrl(account, "", item.path, 480, versionOf(item));
  const imgSrc = item.kind === "image" && posterMissing ? source : thumb;

  const handleError = useCallback(() => {
    if (item.kind === "video" || !posterMissing) setPosterMissing(true);
    else setBroken(true);
  }, [item.kind, posterMissing]);

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (!img || !img.complete) return;
    if (img.naturalWidth > 0) {
      setInstant(true);
      setLoaded(true);
    } else handleError();
  }, [imgSrc, handleError]);

  // A video with no saved poster yet shows its first frame directly; the phone never posts one back.
  if (item.kind === "video" && posterMissing) {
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
        }}
        className="pointer-events-none size-full object-cover"
      />
    );
  }
  if (broken) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- thumbnails come from our own route with their own cache headers
    <img
      ref={imgRef}
      src={imgSrc}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onLoad={() => setLoaded(true)}
      onError={handleError}
      className={cn("size-full object-cover", !instant && "transition-opacity duration-120", loaded ? "opacity-100" : "opacity-0")}
    />
  );
}

export const PC_MEDIA: PhoneMedia = {
  Thumb: PcThumb,
  useSource: (file) => ({ src: originalUrl(file.account, file.item), kind: file.item.kind }),
};

/** The cached 480 px copy of a file on the PC, for the viewer to show while the file itself loads. */
export function pcThumbUrl(file: ViewerFile): string {
  return mediaUrl(file.account, "", file.item.path, 480, versionOf(file.item));
}
