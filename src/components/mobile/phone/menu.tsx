"use client";

import { CheckIcon } from "@/components/icons";
import { PhoneSheet } from "@/components/mobile/phone/sheet";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { useRef } from "react";
import { cn } from "@/lib/cn";

export interface PhoneMenuGroup {
  title: string;
  items: { label: string; on: boolean; press: () => void }[];
}

/** A sheet from the bottom edge. Choosing an item, tapping outside, dragging it down or Back closes it. */
export function PhoneMenu({ label, groups, onClose }: { label: string; groups: PhoneMenuGroup[]; onClose: () => void }) {
  const dismissRef = useRef<(() => void) | null>(null);
  const dismiss = () => dismissRef.current?.();
  useBackLayer(true, dismiss);
  return (
    <PhoneSheet open role="menu" aria-label={label} onClose={onClose} dismissRef={dismissRef}>
      <div className="px-1 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {groups.map((group) => (
          <div key={group.title} role="group" aria-label={group.title} className="border-t border-line first:border-t-0">
            <p className="m-0 px-2.5 pt-2 pb-0.5 text-small text-ink-2">{group.title}</p>
            {group.items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitemcheckbox"
                aria-checked={item.on}
                onClick={() => {
                  item.press();
                  dismiss();
                }}
                className={cn(
                  "flex min-h-11 w-full items-center justify-between rounded-md px-2.5 text-left text-body hover:bg-sunken",
                  item.on && "font-semibold",
                )}
              >
                {item.label}
                {item.on ? <CheckIcon className="size-4" strokeWidth={2.4} /> : null}
              </button>
            ))}
          </div>
        ))}
      </div>
    </PhoneSheet>
  );
}
