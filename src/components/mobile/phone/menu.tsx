"use client";

import { CheckIcon } from "@/components/icons";
import { PhoneSheet } from "@/components/mobile/phone/sheet";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { useRef } from "react";
import { cn } from "@/lib/cn";

export interface PhoneMenuItem {
  label: string;
  /** A choice that is ticked when on. Leave it out for an action (Retry, Delete), which has no tick. */
  on?: boolean;
  press: () => void;
  /** An action that removes or stops something reads in the danger color. */
  danger?: boolean;
  disabled?: boolean;
  /** A short line under the label, e.g. why it is off. */
  hint?: string;
}

export interface PhoneMenuGroup {
  title: string;
  items: PhoneMenuItem[];
}

/** A sheet from the bottom edge. Choosing an item, tapping outside, dragging it down or Back closes it. */
export function PhoneMenu({ label, groups, onClose }: { label: string; groups: PhoneMenuGroup[]; onClose: () => void }) {
  const dismissRef = useRef<(() => void) | null>(null);
  const dismiss = () => dismissRef.current?.();
  useBackLayer(true, dismiss);
  return (
    <PhoneSheet open role="menu" aria-label={label} onClose={onClose} dismissRef={dismissRef}>
      <div className="flex flex-col gap-4 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {groups
          .filter((group) => group.items.length > 0)
          .map((group) => (
            <div key={group.title} role="group" aria-label={group.title}>
              <p className="m-0 px-3.5 pb-1.5 text-small text-ink-2">{group.title}</p>
              <div className="overflow-hidden rounded-lg bg-sunken [&>*+*]:border-t [&>*+*]:border-line">
              {group.items.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role={item.on === undefined ? "menuitem" : "menuitemcheckbox"}
                  aria-checked={item.on}
                  disabled={item.disabled}
                  onClick={() => {
                    item.press();
                    dismiss();
                  }}
                  className={cn(
                    "flex min-h-11.5 w-full items-center justify-between gap-3 px-3.5 text-left text-body active:bg-fill disabled:cursor-not-allowed disabled:text-ink-3 disabled:active:bg-transparent",
                    item.danger && "text-danger",
                  )}
                >
                  <span className="flex min-w-0 flex-col py-2">
                    {item.label}
                    {item.hint ? <span className="text-small text-ink-2">{item.hint}</span> : null}
                  </span>
                  {item.on ? <CheckIcon className="size-4.5 flex-none text-accent" strokeWidth={2.4} /> : null}
                </button>
              ))}
              </div>
            </div>
          ))}
      </div>
    </PhoneSheet>
  );
}
