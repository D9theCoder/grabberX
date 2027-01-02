"use client";

import { useEffect, useState, useTransition } from "react";
import { InputRow } from "@/components/ui/group";
import type { InputRowProps } from "@/components/ui/group";
import { Switch } from "@/components/ui/switch";
import type { SwitchProps } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import type { ActionResult } from "@grabberx/shared/lib/spec";

/** A switch that sits in a Group as a row of its own. */
export function SwitchRow({ className, ...props }: SwitchProps) {
  return <Switch className={cn("min-h-11.5 px-3.5 py-2.5", className)} {...props} />;
}

/**
 * A field that keeps what is typed until it is left, then hands it to `onCommit`, which decides whether to save it.
 * It follows `value` when that changes. Returning false from `onCommit` puts the old value back.
 */
export function DraftRow({
  value,
  onCommit,
  enter,
  ...rest
}: Omit<InputRowProps, "value" | "onChange" | "onBlur" | "onKeyDown"> & {
  value: string;
  onCommit: (draft: string) => void | false;
  /** What Enter does besides typing: hands the value over, or leaves the field, which does too. */
  enter?: "save" | "leave";
}) {
  const [draft, setDraft] = useState(value);
  const [followed, setFollowed] = useState(value);
  if (followed !== value) {
    setFollowed(value);
    setDraft(value);
  }

  function commit() {
    if (onCommit(draft) === false) setDraft(value);
  }

  return (
    <InputRow
      {...rest}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        if (enter === "save") commit();
        else if (enter === "leave") event.currentTarget.blur();
      }}
    />
  );
}

/** Which setting was just saved, for its "Saved"; it clears itself. */
export function useSavedFlash<Key = true>() {
  const [saved, setSaved] = useState<Key | null>(null);
  useEffect(() => {
    if (saved === null) return;
    const timer = setTimeout(() => setSaved(null), 1500);
    return () => clearTimeout(timer);
  }, [saved]);
  return [saved, setSaved] as const;
}

/** Runs Server Actions in a transition and keeps the last one's error. */
export function useAction() {
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  function run<T>(action: () => Promise<ActionResult<T>>, done: (data: T) => void) {
    setError(null);
    start(async () => {
      const result = await action();
      if (result.ok) done(result.data);
      else setError(result.error);
    });
  }
  return { busy, error, setError, run };
}

/**
 * A status the page hands over late, because finding it takes a moment, and that is then read again every `everyMs`
 * while `poll` is on and the window shows.
 */
export function useLiveStatus<T>(
  first: Promise<T | null>,
  read: () => Promise<T | null>,
  when: (status: T | null) => boolean,
  everyMs: number,
) {
  const [status, setStatus] = useState<T | null>(null);
  const poll = when(status);

  useEffect(() => {
    let cancelled = false;
    // A promise from a Server Component is a thenable without .catch(), so wrap it before chaining.
    void Promise.resolve(first).then((next) => {
      if (!cancelled && next) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, [first]);

  useEffect(() => {
    if (!poll) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Wait until a poll finishes before scheduling the next, so a slow server never piles up queued Server Actions.
    const schedule = () => {
      if (!cancelled) timer = setTimeout(() => void tick(), everyMs);
    };
    const tick = async () => {
      if (document.visibilityState !== "hidden") {
        const next = await read().catch(() => null);
        if (!cancelled && next) setStatus(next);
      }
      schedule();
    };
    schedule();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [poll, read, everyMs]);

  return [status, setStatus] as const;
}

/** `list` with `name` added or taken out; folder names compare without case. */
export function toggleName(list: readonly string[], name: string, on: boolean): string[] {
  const key = name.toLowerCase();
  const rest = list.filter((entry) => entry.toLowerCase() !== key);
  if (!on) return rest;
  return rest.length === list.length ? [...list, name] : [...list];
}
