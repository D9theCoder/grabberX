"use client";

import { useState, useTransition } from "react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { LookDialog } from "@/components/ui/look-dialog";
import { Slider } from "@/components/ui/slider";
import { TextField } from "@/components/ui/text-field";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { limitNote, parseSizeGB, sizeChoices, sizeIndex, sizeInGB, sizeLabel, usedAndFree } from "@grabberx/shared/lib/storage";
import type { SizeRange } from "@grabberx/shared/lib/storage";

export interface SizeLimitProps {
  /** Names the dialog: "Limit for thumbnails". */
  title: string;
  /** In MB; null is no limit, which only a control with `none` can have. */
  value: number | null;
  range: SizeRange;
  /** Offers no limit at all, under this name. */
  none?: string;
  /** What is stored now, where that is known. */
  usedBytes?: number | null;
  freeBytes?: number | null;
  room?: { fixedBytes?: number; trimTo?: number };
  /** What goes first when the limit is lowered, or what the limit means. */
  first?: string;
  disabled?: boolean;
  onSave: (mb: number | null) => Promise<ActionResult<unknown>>;
}

/** A limit on storage: a button that shows it, and a dialog with ready-made sizes that says what a lower one removes. */
export function SizeLimit({ title, value, none, disabled, ...rest }: SizeLimitProps) {
  const [open, setOpen] = useState(false);
  // A new form each time, so an abandoned choice is forgotten. The old one stays while the dialog fades out.
  const [opened, setOpened] = useState(0);
  const shown = value === null ? (none ?? "") : sizeLabel(value);
  return (
    <>
      <Button
        size="sm"
        disabled={disabled}
        aria-label={`${title}: ${shown}`}
        aria-haspopup="dialog"
        className="tabular-nums"
        onClick={() => {
          setOpened((count) => count + 1);
          setOpen(true);
        }}
      >
        {value === null ? shown : `Limit ${shown}`}
      </Button>
      <LookDialog open={open} title={title} onClose={() => setOpen(false)}>
        <SizeForm key={opened} {...rest} value={value} none={none} onClose={() => setOpen(false)} />
      </LookDialog>
    </>
  );
}

function SizeForm({
  value,
  range,
  none,
  usedBytes = null,
  freeBytes = null,
  room,
  first,
  onSave,
  onClose,
}: Omit<SizeLimitProps, "title" | "disabled"> & { onClose: () => void }) {
  // Fixed when the dialog opens: sizes that arrive later must not move the slider's stops.
  const [choices] = useState(() => sizeChoices(range, value, usedBytes === null || freeBytes === null ? null : usedBytes + freeBytes));
  const [size, setSize] = useState<number | null>(value);
  const [typed, setTyped] = useState(value === null ? "" : sizeInGB(value));
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  function choose(next: number | null) {
    setSize(next);
    setTyped(next === null ? "" : sizeInGB(next));
    setError(null);
  }

  function type(text: string) {
    setTyped(text);
    const parsed = parseSizeGB(text, range);
    setError("error" in parsed ? parsed.error : null);
    if ("mb" in parsed) setSize(parsed.mb);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (error) return;
    if (size === value) return onClose();
    startSaving(async () => {
      const result = await onSave(size).catch(() => null);
      if (result?.ok) onClose();
      else setError(result?.error ?? "The limit couldn't be saved. Try again.");
    });
  }

  const label = size === null ? (none ?? "") : sizeLabel(size);
  const note = size === null ? "" : limitNote(usedBytes, size, room, first);
  const numbers = usedAndFree(usedBytes, freeBytes);
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div>
        <output className="block text-display tabular-nums">{label}</output>
        {numbers ? <p className="m-0 text-small text-ink-2 tabular-nums">{numbers}</p> : null}
      </div>
      <Slider label="Size" valueText={label} max={choices.length - 1} value={size === null ? choices.length - 1 : sizeIndex(choices, size)} onChange={(index) => choose(choices[index]!)} />
      <div role="group" aria-label="Ready-made sizes" className="flex flex-wrap gap-1.5">
        {choices.map((choice) => (
          <Button key={choice} size="sm" variant={choice === size ? "secondary" : "ghost"} aria-pressed={choice === size} onClick={() => choose(choice)}>
            {sizeLabel(choice)}
          </Button>
        ))}
        {none ? (
          <Button size="sm" variant={size === null ? "secondary" : "ghost"} aria-pressed={size === null} onClick={() => choose(null)}>
            {none}
          </Button>
        ) : null}
      </div>
      <TextField label="Or type a size (GB)" inputMode="decimal" autoComplete="off" value={typed} onChange={(event) => type(event.target.value)} />
      {/* Room for the longest of these, so the buttons stay where they are while the slider moves. */}
      <p role="status" className={`m-0 min-h-12 text-small tabular-nums ${error ? "text-danger" : "text-ink-2"}`}>
        {error ?? note}
      </p>
      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving} disabled={error !== null} className="tabular-nums">
          {size === null ? "Remove limit" : `Set to ${label}`}
        </Button>
      </div>
    </form>
  );
}
