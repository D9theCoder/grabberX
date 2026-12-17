"use client";

import { useState, useTransition } from "react";
import { updateAccount } from "@/app/library/actions";
import type { LibraryMessage } from "@/components/library-table";
import { GlassDateReel } from "@/components/liquid-glass/glass-date-reel";
import { useGlass } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LookDialog } from "@/components/ui/look-dialog";
import { Segmented } from "@/components/ui/segmented";
import { TextField } from "@/components/ui/text-field";
import { addFirstFileAsk } from "@/lib/first-file-ask";
import { notifyRunsChanged } from "@/lib/task-list";
import { NEWEST_FILE_CHOICES, describeUpdateLimit, updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";

type Kind = UpdateLimit["kind"];

const KIND_OPTIONS = [
  { value: "newest", label: "Newest files" },
  { value: "since", label: "Since a date" },
  { value: "between", label: "Between dates" },
];
const COUNT_OPTIONS = [...NEWEST_FILE_CHOICES.map((count) => ({ value: String(count), label: String(count) })), { value: "other", label: "Other" }];

/** The last limits used, so the dialog opens on them next time. */
const LAST_KEY = "grabberx.updateLimit";

interface Draft {
  kind: Kind;
  count: string;
  other: string;
  from: string;
  to: string;
  ask: boolean;
}

const START: Draft = { kind: "newest", count: "10", other: "", from: "", to: "", ask: true };

function readLast(): Draft {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAST_KEY) ?? "null") as Partial<Draft> | null;
    return saved ? { ...START, ...saved } : START;
  } catch {
    return START;
  }
}

function toLimit(draft: Draft): unknown {
  if (draft.kind === "newest") return { kind: "newest", files: Number(draft.count === "other" ? draft.other : draft.count) };
  if (draft.kind === "since") return { kind: "since", from: draft.from };
  return { kind: "between", ...(draft.from ? { from: draft.from } : {}), ...(draft.to ? { to: draft.to } : {}) };
}

/** "Ask me after the first file" means nothing when only one file is asked for. */
function canAsk(draft: Draft): boolean {
  return !(draft.kind === "newest" && (draft.count === "1" || (draft.count === "other" && draft.other.trim() === "1")));
}

function DateInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const glass = useGlass();
  if (glass) {
    return (
      <div className="flex min-w-0 flex-1 flex-col items-center gap-1">
        <span className="text-small text-ink-2">{label}</span>
        <GlassDateReel mode="date" aria-label={label} value={value || null} onValueChange={(next) => onChange(next || "")} />
      </div>
    );
  }
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-label">
      {label}
      <input
        type="date"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-control-sm min-w-0 rounded-sm border border-line-strong bg-surface px-2 text-ink"
      />
    </label>
  );
}

function LimitForm({ folder, onDone, onMessage }: { folder: string; onDone: () => void; onMessage: (message: LibraryMessage) => void }) {
  const [draft, setDraft] = useState<Draft>(readLast);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const patch = (next: Partial<Draft>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...next }));
  };

  function submit() {
    const parsed = updateLimitSchema.safeParse(toLimit(draft));
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the limits.");
      return;
    }
    const limit = parsed.data;
    const ask = draft.ask && canAsk(draft);
    startSaving(async () => {
      try {
        const result = await updateAccount(folder, limit);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        try {
          window.localStorage.setItem(LAST_KEY, JSON.stringify(draft));
        } catch {
          // Only the next default is lost.
        }
        if (ask) addFirstFileAsk(result.data.runId, folder);
        notifyRunsChanged();
        onMessage({ tone: "info", text: `Update for ${folder} is queued with ${describeUpdateLimit(limit)}.` });
        onDone();
      } catch {
        setError("The update couldn't be started.");
      }
    });
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="flex flex-col gap-4"
    >
      <Segmented label="Update" value={draft.kind} onChange={(kind) => patch({ kind: kind as Kind })} options={KIND_OPTIONS} />

      {draft.kind === "newest" ? (
        <div className="flex flex-col gap-2">
          <Segmented label="How many files" size="sm" value={draft.count} onChange={(count) => patch({ count })} options={COUNT_OPTIONS} />
          {draft.count === "other" ? (
            <TextField label="Files" type="number" inputMode="numeric" min={1} max={100000} value={draft.other} autoFocus onChange={(event) => patch({ other: event.target.value })} />
          ) : null}
          <p className="m-0 text-small text-ink-2">
            Counts the newest files on the account, including ones already here. Images and videos are fetched in separate steps, so each step can take this many.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex gap-3">
            <DateInput label={draft.kind === "since" ? "Posted on or after" : "From"} value={draft.from} onChange={(from) => patch({ from })} />
            {draft.kind === "between" ? <DateInput label="To" value={draft.to} onChange={(to) => patch({ to })} /> : null}
          </div>
          <p className="m-0 text-small text-ink-2">
            {draft.kind === "since" ? "Gets every post from that day up to today." : "Leave one date empty to keep that end open."} Files already here are skipped.
          </p>
        </div>
      )}

      {canAsk(draft) ? (
        <label className="flex items-start gap-2.5 text-label">
          <Checkbox checked={draft.ask} onChange={(ask) => patch({ ask })} />
          <span className="flex flex-col gap-0.5">
            Ask me after the first file
            <span className="text-small text-ink-2">Then choose to stop there or keep going.</span>
          </span>
        </label>
      ) : null}

      {error ? (
        <p role="alert" className="m-0 text-small text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Update
        </Button>
      </div>
    </form>
  );
}

/** "Update with limits…": only the newest files, or only posts from a date or between two dates. */
export function UpdateLimitDialog({
  folder,
  onClose,
  onMessage,
}: {
  folder: string | null;
  onClose: () => void;
  onMessage: (message: LibraryMessage) => void;
}) {
  const [shown, setShown] = useState(folder);
  if (folder !== null && folder !== shown) setShown(folder);
  return (
    <LookDialog open={folder !== null} title={`Update ${shown ?? ""} with limits`} onClose={onClose}>
      {shown !== null ? <LimitForm key={shown} folder={shown} onDone={onClose} onMessage={onMessage} /> : null}
    </LookDialog>
  );
}
