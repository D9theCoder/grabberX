"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ViewerFile } from "@/components/gallery/sections";
import type { PhoneMedia } from "@/components/mobile/phone/media";

interface Size {
  width: number;
  height: number;
}

function VideoSlide({
  src,
  active,
  autoplay,
  loop,
  muted,
  poster,
  onMediaNode,
  onSize,
}: {
  src: string;
  active: boolean;
  autoplay: boolean;
  loop: boolean;
  muted: boolean;
  poster?: string;
  onMediaNode?: (node: HTMLVideoElement | null) => void;
  onSize: (size: Size) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    if (active) {
      onMediaNode?.(element);
      // A neighbouring slide loads before it is shown, so its load event has already passed.
      if (element.videoWidth > 0) onSize({ width: element.videoWidth, height: element.videoHeight });
      if (autoplay && element.paused) void element.play().catch(() => {});
    } else if (!element.paused) {
      element.pause();
    }
  }, [active, autoplay, onMediaNode, onSize]);

  return (
    <video
      ref={videoRef}
      src={active ? src : `${src}#t=0.1`}
      preload={active ? "auto" : "metadata"}
      autoPlay={active && autoplay}
      loop={active && loop}
      muted={!active || muted}
      playsInline
      poster={poster}
      onLoadedMetadata={(event) => {
        if (active) onSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight });
      }}
      className={`max-h-full max-w-full touch-none ${active ? "" : "pointer-events-none"}`}
    >
      <track kind="captions" />
    </video>
  );
}

function ImageSlide({
  src,
  alt,
  active,
  thumb,
  onMediaNode,
  onSize,
}: {
  src: string;
  alt: string;
  active: boolean;
  /** The cached small copy under the file, until the file is decoded. */
  thumb?: string;
  onMediaNode?: (node: HTMLImageElement | null) => void;
  onSize: (size: Size) => void;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [cached, setCached] = useState(false);

  useLayoutEffect(() => {
    const element = imageRef.current;
    if (element?.complete && element.naturalWidth > 0) {
      setCached(true);
      setLoaded(true);
    }
  }, [src]);

  useEffect(() => {
    const element = imageRef.current;
    if (!active || !element) return;
    onMediaNode?.(element);
    // A neighbouring slide loads before it is shown, so its load event has already passed.
    if (element.complete && element.naturalWidth > 0) {
      onSize({ width: element.naturalWidth, height: element.naturalHeight });
    }
  }, [active, src, onMediaNode, onSize]);

  return (
    <>
      {thumb && !loaded ? (
        // eslint-disable-next-line @next/next/no-img-element -- the cached thumbnail, shown until the file is decoded
        <img src={thumb} alt="" draggable={false} className="pointer-events-none absolute inset-0 size-full touch-none object-contain select-none" />
      ) : null}
      {/* eslint-disable-next-line @next/next/no-img-element -- the file itself, from the media route or from storage */}
      <img
        ref={imageRef}
        src={src}
        alt={active ? alt : ""}
        draggable={false}
        onLoad={(event) => {
          setLoaded(true);
          if (active) onSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight });
        }}
        className={`max-h-full max-w-full touch-none select-none object-contain ${
          thumb ? `${cached ? "" : "transition-opacity duration-120"} ${loaded ? "opacity-100" : "opacity-0"}` : ""
        }`}
      />
    </>
  );
}

export function ViewerSlide({
  file,
  media,
  thumb,
  active,
  autoplay,
  loop,
  muted,
  onMediaNode,
  onSize,
}: {
  file: ViewerFile;
  media: PhoneMedia;
  thumb?: string;
  active: boolean;
  autoplay: boolean;
  loop: boolean;
  muted: boolean;
  onMediaNode?: (node: HTMLImageElement | HTMLVideoElement | null) => void;
  onSize: (size: Size) => void;
}) {
  const { src, kind, note } = media.useSource(file);
  return (
    <>
      {src === null ? (
        <p className="m-0 px-6 text-center text-small text-on-stage/70">{note ?? "Loading…"}</p>
      ) : kind === "video" ? (
        <VideoSlide
          src={src}
          active={active}
          autoplay={autoplay}
          loop={loop}
          muted={muted}
          poster={thumb}
          onMediaNode={onMediaNode}
          onSize={onSize}
        />
      ) : (
        <ImageSlide src={src} alt={file.item.name} active={active} thumb={thumb} onMediaNode={onMediaNode} onSize={onSize} />
      )}
      {src !== null && note && active ? (
        <p className="pointer-events-none absolute bottom-2 left-1/2 m-0 -translate-x-1/2 rounded-sm bg-stage/75 px-2 py-1 text-small whitespace-nowrap text-on-stage">
          {note}
        </p>
      ) : null}
    </>
  );
}
