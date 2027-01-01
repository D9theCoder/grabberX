"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { findPostsAction } from "@/app/library/gallery-actions";
import { mediaUrl, versionOf } from "@/components/gallery/thumbnail";
import { PlayIcon, StackIcon } from "@/components/icons";
import type { FoundPosts } from "@/lib/post-search";
import { formatCount } from "@grabberx/shared/lib/format";

const TYPING_MS = 350;

export const postSearchHref = (query: string) => `/library?${new URLSearchParams({ view: "search", q: query.trim() }).toString()}`;

/** The posts a search finds, a moment after typing stops. The last answer stays until the next one is here. */
export function usePostHits(query: string): FoundPosts | null {
  const [found, setFound] = useState<FoundPosts | null>(null);
  const text = query.trim();
  useEffect(() => {
    if (text === "") return;
    let live = true;
    const timer = setTimeout(() => {
      findPostsAction(text).then(
        (next) => live && setFound(next),
        () => live && setFound({ posts: [], total: 0, cut: false }),
      );
    }, TYPING_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text]);
  return text === "" ? null : found;
}

/** Where no account has the name: nothing while the posts are looked through, or that they have none either. Posts speak for themselves. */
export function SearchMiss({ query, found }: { query: string; found: FoundPosts | null }) {
  if (found !== null && found.total > 0) return null;
  return (
    <p role="status" className="m-0 text-ink-2">
      {found === null ? "Looking in captions and dates…" : `Nothing matches “${query.trim()}”.`}
    </p>
  );
}

/** Under the accounts of a search, once it finds any: the newest posts, and the way to all of them. */
export function PostHits({ query, found, onOpen }: { query: string; found: FoundPosts | null; onOpen?: () => void }) {
  if (found === null || found.total === 0) return null;
  return (
    <section aria-label="Posts" className="flex flex-col gap-2.5">
      <div className="flex min-h-5.5 items-baseline gap-3">
        <h2 className="m-0 text-title">Posts</h2>
        <Link href={postSearchHref(query)} onClick={onOpen} className="rounded-sm text-link hover:underline">
          Show all {formatCount(found.total)}
          {found.cut ? "+" : ""}
        </Link>
      </div>
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-1.5 p-0">
          {found.posts.map(({ account, item, files }) => (
            <li key={`${account}/${item.path}`}>
              <Link
                href={`/library/${encodeURIComponent(account)}?file=${encodeURIComponent(item.path)}`}
                onClick={onOpen}
                aria-label={`${item.name}, from ${account}`}
                title={account}
                className="relative block aspect-square overflow-hidden rounded-sm bg-sunken"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails come from our own route */}
                <img src={mediaUrl(account, "", item.path, 240, versionOf(item))} alt="" loading="lazy" decoding="async" draggable={false} className="absolute inset-0 size-full object-cover" />
                {item.kind === "video" || files > 1 ? (
                  <span aria-hidden="true" className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-sm bg-stage/80 text-on-stage">
                    {item.kind === "video" ? <PlayIcon className="size-3" fill="currentColor" /> : <StackIcon className="size-3" />}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
    </section>
  );
}
