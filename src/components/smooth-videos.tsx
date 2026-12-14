"use client";

import Link from "next/link";
import { useState } from "react";
import { downloadSmoothed } from "@/components/gallery/file-actions";
import { ChevronIcon } from "@/components/icons";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Group } from "@/components/ui/group";
import { formatBytes } from "@grabberx/shared/lib/format";
import { mediaUrl } from "@/lib/media-url";
import { smoothRemoveLabel, smoothStateText } from "@grabberx/shared/lib/smooth-cache";
import type { SmoothItem, SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";

/** The video's poster. While it is processed, colour crosses it as far as the work has got. */
function Poster({ item }: { item: SmoothItem }) {
  const [missing, setMissing] = useState(false);
  const source = mediaUrl(item.account, "", item.path, 480, item.version);
  const done = item.state === "saved" ? 1 : item.state === "processing" ? item.progress : 0;
  return (
    <span aria-hidden="true" className="relative h-13 w-20 flex-none overflow-hidden rounded-sm bg-fill">
      {missing ? (
        // A video has no poster until one has been made from it.
        <span className="absolute inset-y-0 left-0 bg-fill-2" style={{ width: `${done * 100}%` }} />
      ) : (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- a poster from our own route, next/image would re-encode it */}
          <img src={source} alt="" loading="lazy" onError={() => setMissing(true)} className="size-full object-cover opacity-45 grayscale" />
          {/* eslint-disable-next-line @next/next/no-img-element -- the same poster, in colour up to where processing is */}
          <img src={source} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" style={{ clipPath: `inset(0 ${(1 - done) * 100}% 0 0)` }} />
        </>
      )}
    </span>
  );
}

export function SmoothVideos({
  library,
  limit,
  onStop,
  onDelete,
  onDeleteAll,
}: {
  library: SmoothLibrary;
  /** Settings lists this many under a heading, with a way to the page that lists them all. */
  limit?: number;
  onStop: (item: SmoothItem) => void;
  onDelete: (item: SmoothItem) => void;
  onDeleteAll: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const saved = library.items.filter((item) => item.state === "saved");
  const shown = library.items.slice(0, limit);

  return (
    <>
      <Group
        title={limit === undefined ? undefined : "Processed videos"}
        foot={
          <div className="flex min-h-control-sm flex-wrap items-center justify-between gap-2">
            <span className="tabular-nums">
              {formatBytes(library.usedBytes)} of {formatBytes(library.limitBytes)} used
            </span>
            {saved.length > 0 ? (
              <Button variant="danger" size="sm" onClick={() => setAsking(true)}>
                Delete all
              </Button>
            ) : null}
          </div>
        }
      >
        {library.items.length === 0 ? (
          <p className="m-0 px-3.5 py-3 text-small text-ink-2">
            No videos yet. Turn smooth motion on from a video&apos;s controls, and it is listed here.
          </p>
        ) : (
          shown.map((item) => {
            const name = item.path.slice(item.path.lastIndexOf("/") + 1);
            const working = item.state !== "saved";
            return (
              <div key={item.id} data-smooth-item={item.state} className="flex items-center gap-3 px-3.5 py-2.5">
                <Poster item={item} />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/library/${encodeURIComponent(item.account)}?file=${encodeURIComponent(item.path)}`}
                    title={`${item.account}/${item.path}`}
                    className="block truncate text-label hover:underline"
                  >
                    {item.account}, {name}
                  </Link>
                  <p className="m-0 truncate text-small text-ink-2">{item.madeWith}</p>
                  <p title={smoothStateText(item)} className={`m-0 truncate text-small tabular-nums ${item.state === "failed" ? "text-danger" : "text-ink-2"}`}>
                    {smoothStateText(item)}
                  </p>
                </div>
                {/* One width for every state, so a row keeps its shape when a video finishes. */}
                <div className="flex w-40 flex-none justify-end gap-1">
                  {working ? null : (
                    <Button size="sm" aria-label={`Download ${name}`} onClick={() => downloadSmoothed(`/api/smooth/file?key=${item.id}`)}>
                      Download
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    size="sm"
                    aria-label={`${item.state === "processing" ? "Stop processing" : smoothRemoveLabel(item.state)} ${name}`}
                    onClick={() => (working ? onStop(item) : onDelete(item))}
                  >
                    {smoothRemoveLabel(item.state)}
                  </Button>
                </div>
              </div>
            );
          })
        )}
        {shown.length < library.items.length ? (
          <Link href="/settings/videos" className="flex min-h-11.5 items-center justify-between gap-3 px-3.5 py-2.5 text-accent hover:underline">
            View all {library.items.length} videos
            <ChevronIcon className="size-3.5 flex-none text-ink-3" />
          </Link>
        ) : null}
      </Group>
      <Alert
        open={asking}
        title="Delete all processed videos?"
        confirmLabel="Delete"
        busy={deleting}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setDeleting(true);
          void onDeleteAll().finally(() => {
            setDeleting(false);
            setAsking(false);
          });
        }}
      >
        This frees {formatBytes(library.usedBytes)}. Your original videos stay.
      </Alert>
    </>
  );
}
