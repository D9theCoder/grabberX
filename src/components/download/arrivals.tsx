"use client";

import { useEffect, useState } from "react";
import { mediaUrl, versionOf } from "@/components/gallery/thumbnail";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";

const POLL_MS = 3000;

export interface Arrived {
  runId: string;
  folder: string;
  items: GalleryItem[];
}

function samePaths(a: readonly GalleryItem[], b: readonly GalleryItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item.path === b[index]?.path);
}

/** The pictures a run has saved so far, newest first. Null runId reads nothing. */
export function useArrivals(runId: string | null, active: boolean): Arrived | null {
  const [arrived, setArrived] = useState<Arrived | null>(null);

  useEffect(() => {
    if (!runId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(runId!)}/files`, { cache: "no-store" });
        if (response.ok && alive) {
          const body = (await response.json()) as Omit<Arrived, "runId">;
          setArrived((current) =>
            current?.runId === runId && samePaths(current.items, body.items) ? current : { runId: runId!, ...body },
          );
        }
      } catch {
        /* try again at the next tick */
      }
      if (alive && active) timer = setTimeout(load, POLL_MS);
    }
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [runId, active]);

  return arrived && arrived.runId === runId ? arrived : null;
}

/** Only a picture that is new to the grid animates in; the ones already there just move along. */
export function ArrivalGrid({ arrived }: { arrived: Arrived }) {
  return (
    <div aria-hidden="true" className="mx-auto mt-10 grid w-full max-w-190 grid-cols-4 gap-0.75 sm:grid-cols-8">
      {arrived.items.map((item, index) => (
        <span
          key={item.path}
          style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }}
          className="motion-land relative aspect-square overflow-hidden rounded-[3px] bg-sunken"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails come from our own route */}
          <img
            src={mediaUrl(arrived.folder, "", item.path, 240, versionOf(item))}
            alt=""
            decoding="async"
            draggable={false}
            className="absolute inset-0 size-full object-cover"
          />
        </span>
      ))}
    </div>
  );
}
