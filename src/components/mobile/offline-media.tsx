"use client";

import { useEffect, useState } from "react";
import { versionOf } from "@/components/gallery/thumbnail";
import { PlayIcon } from "@/components/icons";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import type { GalleryItem } from "@/lib/gallery";
import { OFFLINE_FILES_CACHE, OFFLINE_THUMBS_CACHE, offlineFileUrl, offlineThumbUrl } from "@/lib/offline";

function folderOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

const thumbKey = (account: string, item: GalleryItem) =>
  offlineThumbUrl(account, folderOf(item.path), item.name, versionOf(item));
const copyKey = (account: string, item: GalleryItem) =>
  offlineFileUrl(account, folderOf(item.path), item.name, versionOf(item));

async function cachedBlob(cacheName: string, url: string): Promise<Blob | null> {
  if (typeof caches === "undefined") return null;
  const response = await (await caches.open(cacheName)).match(url);
  return response?.ok ? response.blob() : null;
}

function OfflineThumb({ account, item }: { account: string; item: GalleryItem }) {
  const url = thumbKey(account, item);
  const [state, setState] = useState<{ src: string | null; missing: boolean }>({ src: null, missing: false });

  useEffect(() => {
    let cancelled = false;
    let created: string | null = null;
    void cachedBlob(OFFLINE_THUMBS_CACHE, url)
      .catch(() => null)
      .then((blob) => {
        if (cancelled) return;
        if (blob) created = URL.createObjectURL(blob);
        setState({ src: created, missing: created === null });
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [url]);

  if (state.src) {
    // eslint-disable-next-line @next/next/no-img-element -- local blob URL from Cache Storage
    return <img src={state.src} alt="" decoding="async" draggable={false} className="size-full object-cover" />;
  }
  if (!state.missing) return null;
  return (
    <span className="flex size-full flex-col items-center justify-center gap-1 p-1 text-ink-2">
      {item.kind === "video" ? <PlayIcon className="size-5" /> : null}
      <span className="max-w-full truncate font-mono text-[11px]">{item.name}</span>
    </span>
  );
}

/** The saved reduced-quality copy where there is one, otherwise the 320 px thumbnail. */
export const OFFLINE_MEDIA: PhoneMedia = {
  Thumb: OfflineThumb,
  useSource: ({ account, item }) => {
    const copy = copyKey(account, item);
    const thumb = thumbKey(account, item);
    const kind = item.kind;
    const [state, setState] = useState<{ key: string; src: string | null; full: boolean }>({
      key: "",
      src: null,
      full: false,
    });

    useEffect(() => {
      let cancelled = false;
      let created: string | null = null;
      void (async () => {
        const full = await cachedBlob(OFFLINE_FILES_CACHE, copy).catch(() => null);
        const blob = full
          ? kind === "video" && !full.type
            ? new Blob([full], { type: "video/mp4" })
            : full
          : await cachedBlob(OFFLINE_THUMBS_CACHE, thumb).catch(() => null);
        if (cancelled) return;
        if (blob) created = URL.createObjectURL(blob);
        setState({ key: copy, src: created, full: full !== null });
      })();
      return () => {
        cancelled = true;
        if (created) URL.revokeObjectURL(created);
      };
    }, [copy, thumb, kind]);

    if (state.key !== copy) return { src: null, kind };
    if (state.src === null) return { src: null, kind, note: "Nothing of this file is saved on this phone." };
    if (state.full) return { src: state.src, kind, note: "Saved offline copy" };
    return {
      src: state.src,
      kind: "image",
      note: kind === "video" ? "Video preview, play it with your PC on" : "Thumbnail only, original on your PC",
    };
  },
};
