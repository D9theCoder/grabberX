"use client";

import { useEffect, useState, useTransition } from "react";
import { previewSplitAccount, splitAccount } from "@/app/library/actions";
import { Spinner } from "@/components/ui/button";
import { DialogActions, LookDialog } from "@/components/ui/look-dialog";
import { TextField } from "@/components/ui/text-field";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { splitGroupDetail, splitTargetProblem } from "@grabberx/shared/lib/site-split";
import type { SplitPlan, SplitResult } from "@grabberx/shared/lib/site-split";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { SiteId } from "@grabberx/shared/lib/spec";

function SplitForm({
  folder,
  onDone,
  onSplit,
}: {
  folder: string;
  onDone: () => void;
  onSplit: (result: SplitResult) => void;
}) {
  const [plan, setPlan] = useState<SplitPlan | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [targets, setTargets] = useState<Partial<Record<SiteId, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    let cancelled = false;
    void previewSplitAccount(folder)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setLoadError(result.error);
          return;
        }
        setPlan(result.data);
        const initial: Partial<Record<SiteId, string>> = {};
        for (const group of result.data.groups) {
          if (!group.keep) initial[group.site] = group.folder;
        }
        setTargets(initial);
      })
      .catch(() => {
        if (!cancelled) setLoadError("The folder couldn't be inspected.");
      });
    return () => {
      cancelled = true;
    };
  }, [folder]);

  if (loadError) {
    return (
      <div className="flex flex-col gap-4">
        <p role="alert" className="m-0 text-label text-danger">
          {loadError}
        </p>
        <DialogActions confirm="Split folder" busy={false} disabled onCancel={onDone} />
      </div>
    );
  }

  if (!plan) {
    return (
      <div className="flex items-center gap-2 py-4 text-label text-ink-2">
        <Spinner />
        <span>Checking files and download history…</span>
      </div>
    );
  }

  const kept = plan.groups.find((group) => group.keep);
  const moved = plan.groups.filter((group) => !group.keep);

  const fieldError = (site: SiteId) => splitTargetProblem(targets[site] ?? "", plan.source) ?? undefined;

  const hasInvalid = moved.some((group) => fieldError(group.site) !== undefined);

  function submit() {
    if (hasInvalid || saving) return;
    setSubmitError(null);
    startSaving(async () => {
      try {
        const result = await splitAccount(folder, targets);
        if (result.ok) {
          onSplit(result.data);
          onDone();
        } else {
          setSubmitError(result.error);
        }
      } catch {
        setSubmitError("The folder couldn't be split.");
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
      <p className="m-0 text-label text-ink-2">
        Nothing is deleted. Files, download archives, favorites, and run history are separated so each site updates on its own.
      </p>

      {kept ? (
        <div className="rounded-lg bg-sunken px-3 py-2.5 text-label">
          <div className="font-medium text-ink">
            Stays in <span className="break-all">{kept.folder}</span> · {siteDef(kept.site).label}
          </div>
          <div className="mt-0.5 text-small text-ink-2 tabular-nums">
            {splitGroupDetail(kept)}
          </div>
        </div>
      ) : null}

      {moved.map((group) => {
        const err = fieldError(group.site);
        return (
          <TextField
            key={group.site}
            label={`Folder for ${siteDef(group.site).label}`}
            value={targets[group.site] ?? ""}
            error={err}
            hint={err ? undefined : `Moves ${splitGroupDetail(group)}.`}
            disabled={saving}
            onChange={(event) => setTargets((current) => ({ ...current, [group.site]: event.target.value }))}
          />
        );
      })}

      {plan.unclassifiedFiles > 0 ? (
        <p className="m-0 text-small text-ink-2">
          {formatCount(plan.unclassifiedFiles)} {plan.unclassifiedFiles === 1 ? "file" : "files"} (
          {formatBytes(plan.unclassifiedBytes)}) couldn&apos;t be matched to a site and will stay in {plan.source}.
        </p>
      ) : null}

      {plan.onDrive ? (
        <p className="m-0 text-small text-ink-2">
          Nothing on Google Drive is deleted. Moved files are hidden from {plan.source} on this PC so they do not appear twice.
        </p>
      ) : null}

      {submitError ? (
        <p role="alert" className="m-0 text-label text-danger">
          {submitError}
        </p>
      ) : null}

      <DialogActions confirm="Split folder" busy={saving} disabled={hasInvalid} onCancel={onDone} />
    </form>
  );
}

/** Previews and executes splitting a mixed-site folder into one folder per site. */
export function SplitFolderDialog({
  folder,
  onClose,
  onSplit,
}: {
  folder: string | null;
  onClose: () => void;
  onSplit: (result: SplitResult) => void;
}) {
  const [shown, setShown] = useState(folder);
  if (folder !== null && folder !== shown) setShown(folder);

  return (
    <LookDialog open={folder !== null} title={`Split ${shown ?? ""}`} wide onClose={onClose}>
      {shown !== null ? <SplitForm key={shown} folder={shown} onDone={onClose} onSplit={onSplit} /> : null}
    </LookDialog>
  );
}
