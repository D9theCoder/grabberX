"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { KeyboardEvent } from "react";
import { jumpTargets } from "@/app/library/actions";
import { PostHits, postSearchHref, SearchMiss, usePostHits } from "@/components/gallery/post-hits";
import { LookDialog } from "@/components/ui/look-dialog";
import { SearchField } from "@/components/ui/search-field";
import { cn } from "@/lib/cn";
import { jumpMatches, QUICK_JUMP_EVENT } from "@/lib/quick-jump";
import type { JumpTarget } from "@/lib/quick-jump";

function JumpForm({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [targets, setTargets] = useState<JumpTarget[] | null>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);

  useEffect(() => {
    let live = true;
    jumpTargets().then(
      (list) => live && setTargets(list),
      () => live && setTargets([]),
    );
    return () => {
      live = false;
    };
  }, []);

  const matches = jumpMatches(targets ?? [], query);
  const hits = usePostHits(query);
  const active = Math.min(at, matches.length - 1);

  function open(target: JumpTarget | undefined) {
    if (!target) return;
    onClose();
    router.push(target.href);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length > 0) setAt((active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (matches.length > 0) open(matches[active]);
      else if (hits && hits.total > 0) open({ name: "Posts", detail: "", href: postSearchHref(query) });
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <SearchField
        label="Search accounts and posts"
        placeholder="Search accounts and posts"
        value={query}
        onChange={(next) => {
          setQuery(next);
          setAt(0);
        }}
        onKeyDown={onKeyDown}
        ref={(input) => input?.focus()}
        className="w-full"
      />
      {/* As high as a full list from the start, so nothing moves while it is typed in. */}
      <div className="flex h-96 flex-col gap-4 overflow-y-auto">
      <ul aria-label="Accounts and albums" className="m-0 flex list-none flex-col gap-px p-0">
        {matches.map((target, index) => (
          <li key={target.href}>
            <button
              type="button"
              aria-current={index === active ? "true" : undefined}
              onPointerMove={() => index !== active && setAt(index)}
              onClick={() => open(target)}
              className={cn("flex h-9 w-full items-center gap-3 rounded-sm px-2.5 text-left", index === active && "bg-primary text-on-primary")}
            >
              <span className="min-w-0 flex-1 truncate">{target.name}</span>
              <span className={cn("flex-none text-small", index === active ? "text-on-primary" : "text-ink-2")}>{target.detail}</span>
            </button>
          </li>
        ))}
      </ul>
      {targets !== null && matches.length === 0 && query.trim() !== "" ? <SearchMiss query={query} found={hits} /> : null}
      {query.trim() === "" ? null : <PostHits query={query} found={hits} onOpen={onClose} />}
      </div>
    </div>
  );
}

/** Ctrl+K on any page: accounts and albums by name, with the posts found by caption or date under them. Enter opens the first. */
export function QuickJump() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const off = pathname === "/welcome";
  useEffect(() => {
    if (off) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      event.preventDefault();
      // Not over another dialog, which would be left open behind the new page.
      setOpen((current) => !current && !document.querySelector("[role='dialog'], [role='alertdialog']"));
    };
    const show = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(QUICK_JUMP_EVENT, show);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(QUICK_JUMP_EVENT, show);
    };
  }, [off]);

  return (
    <LookDialog still open={open} title="Search" wide onClose={() => setOpen(false)}>
      {open ? <JumpForm onClose={() => setOpen(false)} /> : null}
    </LookDialog>
  );
}
