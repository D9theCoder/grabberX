"use client";

import { useEffect, useState, useTransition } from "react";
import { readTakes, saveTakesOf, updateAccount, updateCheckState, updateSelected } from "@/app/library/actions";
import type { LibraryMessage } from "@/components/library-table";
import { GlassDateReel } from "@/components/liquid-glass/glass-date-reel";
import { useGlass } from "@/components/look-provider";
import { Button, SwapLabel } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LookDialog } from "@/components/ui/look-dialog";
import { Segmented } from "@/components/ui/segmented";
import { TextField } from "@/components/ui/text-field";
import { Switch } from "@/components/ui/switch";
import { staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";
import { addFirstFileAsk } from "@/lib/first-file-ask";
import { notifyRunsChanged } from "@/lib/task-list";
import { NEWEST_FILE_CHOICES, describeUpdateLimit, updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { contentOffered, describeTake, isSameTake, MEDIA_OPTIONS, NOTHING_TAKEN, patchedTake, sharedTake, TAKE_HINTS } from "@grabberx/shared/lib/update-take";
import type { AccountTake, TakePatch } from "@grabberx/shared/lib/update-take";
import { formatCount } from "@grabberx/shared/lib/format";
import type { Media } from "@grabberx/shared/lib/spec";
import { CONTENT_LABELS, contentChoices } from "@grabberx/shared/lib/stories";
import { updateAllMessage } from "@/lib/update-messages";


/** "all" is no limit: everything new. "now" leaves accounts with different limits as they are. */
type Kind = UpdateLimit["kind"] | "all" | "now";

const KIND_OPTIONS = [
  { value: "all", label: "All new" },
  { value: "newest", label: "Newest" },
  { value: "since", label: "Since" },
  { value: "between", label: "Between" },
];
const COUNT_OPTIONS = [...NEWEST_FILE_CHOICES.map((count) => ({ value: String(count), label: String(count) })), { value: "other", label: "Other" }];

interface LimitDraft {
  kind: Kind;
  count: string;
  other: string;
  from: string;
  to: string;
  ask: boolean;
}

const START: LimitDraft = { kind: "all", count: "10", other: "", from: "", to: "", ask: true };

/** Opens on the limit the updates have now. */
function draftOf(limit: UpdateLimit | null | undefined): LimitDraft {
  if (limit === undefined) return { ...START, kind: "now" };
  if (limit === null) return START;
  if (limit.kind === "newest") {
    const listed = NEWEST_FILE_CHOICES.some((count) => count === limit.files);
    return { ...START, kind: "newest", count: listed ? String(limit.files) : "other", other: listed ? "" : String(limit.files) };
  }
  return { ...START, kind: limit.kind, from: limit.from ?? "", to: limit.kind === "between" ? (limit.to ?? "") : "" };
}

function toLimit(draft: LimitDraft): unknown {
  if (draft.kind === "newest") return { kind: "newest", files: Number(draft.count === "other" ? draft.other : draft.count) };
  if (draft.kind === "since") return { kind: "since", from: draft.from };
  return { kind: "between", ...(draft.from ? { from: draft.from } : {}), ...(draft.to ? { to: draft.to } : {}) };
}

/** "Ask me after the first file" means nothing when only one file is asked for. */
function canAsk(draft: LimitDraft): boolean {
  return draft.kind !== "all" && draft.kind !== "now" && !(draft.kind === "newest" && (draft.count === "1" || (draft.count === "other" && draft.other.trim() === "1")));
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

/** Which accounts, and what their updates take now: null while that is read. */
function useTakes(folders: readonly string[]): AccountTake[] | "failed" | null {
  const [takes, setTakes] = useState<AccountTake[] | "failed" | null>(null);
  const key = folders.join("\0");
  useEffect(() => {
    let live = true;
    readTakes(key.split("\0")).then(
      (result) => live && setTakes(result.ok ? result.data : "failed"),
      () => live && setTakes("failed"),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return takes;
}

/** Posts, stories and highlights, and which files of them. One that the accounts differ in is left alone until it is pressed. */
function TakeFields({ takes, patch, onPatch }: { takes: readonly AccountTake[]; patch: TakePatch; onPatch: (next: TakePatch) => void }) {
  const now = sharedTake(takes);
  const kinds = contentOffered(takes.map((take) => take.site));
  const media = patch.media ?? now.media;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
      <legend className="mb-2 p-0 text-label font-semibold">What to get</legend>
      {kinds.length > 1
        ? kinds.map((kind) => {
            const has = takes.filter((take) => take.content.includes(kind)).length;
            const able = takes.filter((take) => contentChoices(take.site).includes(kind)).length;
            const on = patch.content?.[kind] ?? now.content[kind] ?? (has === able);
            const differs = patch.content?.[kind] === undefined && has > 0 && has < able;
            const note = differs ? `On for ${has} of ${able}. It stays so unless you change it.` : kind === "posts" ? null : able < takes.length ? `For the ${able} ${able === 1 ? "account" : "accounts"} whose site has them.` : TAKE_HINTS[kind];
            return (
              <label key={kind} className="flex items-start gap-2.5 text-label">
                <Checkbox checked={on} onChange={(next) => onPatch({ ...patch, content: { ...patch.content, [kind]: next } })} />
                <span className="flex flex-col gap-0.5">
                  {CONTENT_LABELS[kind]}
                  {note ? <span className="text-small text-ink-2">{note}</span> : null}
                </span>
              </label>
            );
          })
        : null}
      <Segmented
        label="Photos or videos"
        size="sm"
        value={media ?? ""}
        onChange={(next) => onPatch({ ...patch, media: next === "" ? undefined : (next as Media) })}
        options={now.media === undefined ? [{ value: "", label: "As now" }, ...MEDIA_OPTIONS] : MEDIA_OPTIONS}
      />
    </fieldset>
  );
}

/** The last check looked at every one of these accounts and found nothing new. */
function useNothingNew(folders: readonly string[]): boolean {
  const [state, setState] = useState<UpdateCheckState | null>(null);
  useEffect(() => {
    let live = true;
    updateCheckState().then(
      (next) => live && setState(next),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  if (state?.status !== "done" || state.cancelled) return false;
  const notCurrent = new Set([...staleResults(state), ...state.results.filter((result) => result.state === "unknown")].map(({ folder }) => folder.toLowerCase()));
  return folders.every((folder) => !notCurrent.has(folder.toLowerCase()));
}

function LimitForm({ folders, onDone, onMessage }: { folders: readonly string[]; onDone: (done: boolean) => void; onMessage: (message: LibraryMessage) => void }) {
  const [take, setTake] = useState<TakePatch>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const [later, setLater] = useState(true);
  const nothingNew = useNothingNew(folders);
  const takes = useTakes(folders);
  const known = Array.isArray(takes) ? takes : [];
  const saved = sharedTake(known).limit;
  const [edited, setDraft] = useState<LimitDraft | null>(null);
  const draft = edited ?? (known.length > 0 ? draftOf(saved) : START);
  const open = draft.kind === "all" || draft.kind === "now";
  const parsed = open ? null : updateLimitSchema.safeParse(toLimit(draft));
  const limit = parsed?.success ? parsed.data : undefined;
  /** All that is to change, the limit too. */
  const wanted: TakePatch = { ...take, ...(draft.kind === "now" || (parsed && !parsed.success) ? {} : { limit: limit ?? null }) };
  const patched = known.map((now) => ({ now, next: patchedTake(now.site, now, wanted) }));
  const empty = patched.some(({ next }) => next === null);
  const changed = patched.some(({ now, next }) => next !== null && !isSameTake(now, next));
  const patch = (next: Partial<LimitDraft>) => {
    setError(null);
    setDraft((current) => ({ ...(current ?? draft), ...next }));
  };
  /** Another kind of file, or an older time, can hold more than the check looked for. */
  const wider = take.media !== undefined || Object.values(take.content ?? {}).some(Boolean) || !open;
  const onlySave = later && changed && nothingNew && !wider;
  const one = folders.length === 1 ? folders[0]! : null;
  const whom = one ?? `${formatCount(folders.length)} accounts`;

  function run(work: () => Promise<string | null>) {
    startSaving(async () => {
      try {
        const problem = await work();
        if (problem !== null) setError(problem);
        else onDone(true);
      } catch {
        setError("That didn't work. Try again.");
      }
    });
  }

  /** Why what is on the form can't be used, or null when it can. */
  const problemOf = () => (empty ? NOTHING_TAKEN : parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? "Check the limits.") : null);

  function save() {
    const problem = problemOf();
    if (problem) return setError(problem);
    run(async () => {
      const result = await saveTakesOf([...folders], wanted);
      if (!result.ok) return result.error;
      const next = patched.length === 1 ? patched[0]!.next : null;
      onMessage({ tone: "info", text: next ? `Updates of ${whom} take ${describeTake(next)} from now on.` : `Saved what the updates of ${whom} take.` });
      return null;
    });
  }

  /** Starts an update with what is on the form. `once`: later ones stay as they were. */
  function update(once: boolean) {
    const problem = problemOf();
    if (problem) return setError(problem);
    // The limit is also named by itself: a window asked for now is read whole, though newer posts are here already.
    const asked = { ...(limit ? { limit } : {}), ...(changed ? { take: { ...wanted, ...(once ? { once } : {}) } } : {}) };
    const ask = one !== null && draft.ask && canAsk(draft);
    run(async () => {
      const reach = limit ? ` with ${describeUpdateLimit(limit)}` : "";
      if (one !== null) {
        const result = await updateAccount(one, asked);
        if (!result.ok) return result.error;
        if (ask) addFirstFileAsk(result.data.runId, one);
        onMessage({ tone: "info", text: `Update for ${one} is queued${reach}.` });
      } else {
        const result = await updateSelected([...folders], asked);
        if (!result.ok) return result.error;
        onMessage(updateAllMessage(result.data));
      }
      notifyRunsChanged();
      return null;
    });
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (onlySave) save();
        else update(!later);
      }}
      className="flex flex-col gap-4"
    >
      {takes === null ? (
        // As high as the choices of an account with stories, so little moves once they are read.
        <p className="m-0 min-h-44 text-small text-ink-2">Reading what {one === null ? "these accounts get" : "this account gets"} now…</p>
      ) : known.length > 0 ? (
        <TakeFields
          takes={known}
          patch={take}
          onPatch={(next) => {
            setError(null);
            setTake(next);
          }}
        />
      ) : null}
      <div className="flex flex-col gap-2">
        <span className="text-label font-semibold">How far back</span>
        <Segmented label="How far back" value={draft.kind} onChange={(kind) => patch({ kind: kind as Kind })} options={saved === undefined && known.length > 1 ? [{ value: "now", label: "As now" }, ...KIND_OPTIONS] : KIND_OPTIONS} />
      </div>

      {draft.kind === "newest" ? (
        <div className="flex flex-col gap-2">
          <Segmented label="How many files" size="sm" value={draft.count} onChange={(count) => patch({ count })} options={COUNT_OPTIONS} />
          {draft.count === "other" ? (
            <TextField label="Files" type="number" inputMode="numeric" min={1} max={100000} value={draft.other} autoFocus onChange={(event) => patch({ other: event.target.value })} />
          ) : null}
          <p className="m-0 text-small text-ink-2">
            Counts the newest files on the account, including ones already here. Photos and videos are counted separately.
          </p>
        </div>
      ) : open ? (
        <p className="m-0 text-small text-ink-2">{draft.kind === "now" ? "These accounts differ. Each keeps what it has." : "Everything new since the last update."}</p>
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

      {one !== null && canAsk(draft) ? (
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

      <Switch label="Use this for later updates too" hint="Automatic updates included." checked={later} onChange={setLater} />

      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={saving} onClick={() => onDone(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          <SwapLabel others={["Update", "Save"]}>{onlySave ? "Save" : "Update"}</SwapLabel>
        </Button>
      </div>
    </form>
  );
}

/**
 * "Update settings…", for one account or several: what their updates take and how far back they go. It can be saved for
 * later updates, used for one update now, or both.
 */
export function UpdateLimitDialog({
  folders,
  onClose,
  onMessage,
}: {
  folders: readonly string[] | null;
  /** `done`: something was started or saved. */
  onClose: (done: boolean) => void;
  onMessage: (message: LibraryMessage) => void;
}) {
  const [shown, setShown] = useState(folders);
  if (folders !== null && folders.join("\0") !== shown?.join("\0")) setShown(folders);
  const title = shown?.length === 1 ? `Update settings for ${shown[0]}` : `Update settings for ${formatCount(shown?.length ?? 0)} accounts`;
  return (
    <LookDialog wide open={folders !== null} title={title} onClose={() => onClose(false)}>
      {shown !== null && folders !== null ? <LimitForm key={shown.join("\0")} folders={shown} onDone={onClose} onMessage={onMessage} /> : null}
    </LookDialog>
  );
}
