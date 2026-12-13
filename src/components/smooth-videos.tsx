"use client";

import Link from "next/link";
import { useState } from "react";
import { downloadSmoothed } from "@/components/gallery/file-actions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Group } from "@/components/ui/group";
import { formatBytes } from "@/lib/format";
import { mediaUrl } from "@/lib/media-url";
import { formatLeft } from "@/lib/smooth-cache";
import type { SmoothItem, SmoothLibrary } from "@/lib/smooth-cache";

/** Saved videos shown before the rest are asked for. Ones being made are always shown. */
const SAVED_SHOWN = 5;

function stateText(item: SmoothItem): string {
  if (item.state === "saved") return `Saved, ${formatBytes(item.bytes ?? 0)}`;
  if (item.state === "failed") return item.note ?? "Couldn't process this video.";
  if (item.state === "waiting") return "Waiting to be processed";
  if (item.note) return item.note;
  return [`Processing, ${Math.floor(item.progress * 100)}%`, formatLeft(item.left)].filter(Boolean).join(", ");
}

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
  onStop,
  onDelete,
  onDeleteAll,
}: {
  library: SmoothLibrary;
  onStop: (item: SmoothItem) => void;
  onDelete: (item: SmoothItem) => void;
  onDeleteAll: () => Promise<void>;
}) {
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const saved = library.items.filter((item) => item.state === "saved");
  const hidden = new Set(all ? [] : saved.slice(SAVED_SHOWN).map((item) => item.id));
  const shown = library.items.filter((item) => !hidden.has(item.id));

  return (
    <>
      <Group
        title="Processed videos"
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
                  <p title={stateText(item)} className={`m-0 truncate text-small tabular-nums ${item.state === "failed" ? "text-danger" : "text-ink-2"}`}>
                    {stateText(item)}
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
                    aria-label={`${working ? (item.state === "processing" ? "Stop processing" : "Remove") : "Delete"} ${name}`}
                    onClick={() => (working ? onStop(item) : onDelete(item))}
                  >
                    {item.state === "processing" ? "Stop" : working ? "Remove" : "Delete"}
                  </Button>
                </div>
              </div>
            );
          })
        )}
        {saved.length > SAVED_SHOWN ? (
          <div className="px-1 py-1">
            <Button variant="plain" size="sm" aria-expanded={all} onClick={() => setAll((open) => !open)}>
              {all ? "Show fewer" : `Show all ${saved.length} saved`}
            </Button>
          </div>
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
