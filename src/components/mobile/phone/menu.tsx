"use client";

import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { CheckIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

export interface PhoneMenuGroup {
  title: string;
  items: { label: string; on: boolean; press: () => void }[];
}

/** A small panel under the top-right button. Choosing an item or tapping outside closes it. */
export function PhoneMenu({ label, groups, onClose }: { label: string; groups: PhoneMenuGroup[]; onClose: () => void }) {
  useBackLayer(true, onClose);
  return (
    <>
      <button type="button" aria-label="Close the menu" onClick={onClose} className="fixed inset-0 z-50 cursor-default" />
      <div
        role="menu"
        aria-label={label}
        className="fixed top-[calc(env(safe-area-inset-top)+3.25rem)] right-2 z-50 max-h-[70dvh] w-58 overflow-y-auto rounded-lg border border-line-strong bg-surface p-1 text-ink [--focus:var(--color-ink)]"
      >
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
                  onClose();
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
    </>
  );
}
