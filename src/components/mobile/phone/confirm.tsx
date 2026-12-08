"use client";

import { useRef, useState } from "react";
import { PhoneSheet } from "@/components/mobile/phone/sheet";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";

/** A bottom sheet that asks before something that can't be undone; Cancel, tapping outside or Back leave it. */
export function PhoneConfirm({
  title,
  body,
  action,
  onConfirm,
  onClose,
}: {
  title: string;
  body: string;
  /** The verb on the button, e.g. "Delete". */
  action: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dismissRef = useRef<(() => void) | null>(null);
  const dismiss = () => dismissRef.current?.();
  useBackLayer(true, dismiss);
  return (
    <PhoneSheet open role="alertdialog" aria-label={title} onClose={onClose} dismissRef={dismissRef}>
      <div className="flex flex-col gap-4 px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex flex-col gap-1">
          <h2 className="m-0 text-title">{title}</h2>
          <p className="m-0 text-body text-ink-2">{body}</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={dismiss} className="min-h-12 rounded-lg text-body font-semibold transition-[scale,opacity] duration-120 ease-out active:scale-[0.97] bg-fill">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              dismiss();
            }}
            className="min-h-12 rounded-lg text-body font-semibold transition-[scale,opacity] duration-120 ease-out active:scale-[0.97] bg-fill text-danger"
          >
            {action}
          </button>
        </div>
      </div>
    </PhoneSheet>
  );
}

/** A bottom sheet with one text field, e.g. a folder's new name. Saving with an unchanged or empty value is off. */
export function PhonePrompt({
  title,
  label,
  initial,
  action,
  hint,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial: string;
  action: string;
  hint?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const dismissRef = useRef<(() => void) | null>(null);
  const dismiss = () => dismissRef.current?.();
  useBackLayer(true, dismiss);
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  const ready = trimmed !== "" && trimmed !== initial;
  return (
    <PhoneSheet open role="dialog" aria-label={title} onClose={onClose} dismissRef={dismissRef}>
      <form
        className="flex flex-col gap-4 px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          onSubmit(trimmed);
          dismiss();
        }}
      >
        <h2 className="m-0 text-title">{title}</h2>
        <label className="flex flex-col gap-1.5">
          <span className="text-small text-ink-2">{label}</span>
          <input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="min-h-12 rounded-lg bg-sunken px-3.5 text-body outline-none focus:shadow-[0_0_0_3px_var(--color-focus)]"
          />
          {hint ? <span className="text-small text-ink-2">{hint}</span> : null}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={dismiss} className="min-h-12 rounded-lg text-body font-semibold transition-[scale,opacity] duration-120 ease-out active:scale-[0.97] bg-fill">
            Cancel
          </button>
          <button type="submit" disabled={!ready} className="min-h-12 rounded-lg text-body font-semibold transition-[scale,opacity] duration-120 ease-out active:scale-[0.97] bg-primary text-on-primary disabled:opacity-40 disabled:active:scale-100">
            {action}
          </button>
        </div>
      </form>
    </PhoneSheet>
  );
}
