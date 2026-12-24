"use client";

import { useGlass } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import type { GallerySort } from "@grabberx/shared/lib/gallery";

const OPTIONS = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

/** The phone's icons for the same button (`menu-icons.tsx`): a calendar with an arrow down for newest first, up for oldest. */
function OrderIcon({ sort }: { sort: GallerySort }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-4">
      <path d="M8 2v4M16 2v4M3 10h18M21 12.343V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7.2" />
      <path d={sort === "newest" ? "M15 18l3 3 3-3M18 21v-6" : "M15 18l3-3 3 3M18 21v-6"} />
    </svg>
  );
}

/** Newest or oldest first. In Liquid Glass it is one round button that turns the order over, as on the phone. */
export function SortToggle({ sort, onSort }: { sort: GallerySort; onSort: (sort: GallerySort) => void }) {
  if (useGlass()) {
    return (
      <Button icon={<OrderIcon sort={sort} />} onClick={() => onSort(sort === "newest" ? "oldest" : "newest")}>
        {sort === "newest" ? "Newest first" : "Oldest first"}
      </Button>
    );
  }
  return <Segmented label="Sort by" size="sm" value={sort} onChange={(value) => onSort(value as GallerySort)} options={OPTIONS} />;
}
