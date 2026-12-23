"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { KeyboardEvent } from "react";
import { jumpTargets } from "@/app/library/actions";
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
      open(matches[active]);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <SearchField
        label="Account or album"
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
      <ul aria-label="Accounts and albums" className="m-0 flex h-72 list-none flex-col gap-px overflow-y-auto p-0">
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
        {targets !== null && matches.length === 0 ? <li className="px-2.5 py-2 text-ink-2">Nothing in the library has that name.</li> : null}
      </ul>
    </div>
  );
}

/** Ctrl+K on any page: type part of a name, and Enter opens that account or album. */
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
    <LookDialog open={open} title="Go to" wide onClose={() => setOpen(false)}>
      {open ? <JumpForm onClose={() => setOpen(false)} /> : null}
    </LookDialog>
  );
}
