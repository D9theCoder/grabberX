"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { duplicateScanAction, forgetDuplicatesAction, startDuplicateScanAction } from "@/app/library/duplicate-actions";
import { BackToLibrary } from "@/components/back-link";
import { ConfirmDelete, deleteBody } from "@/components/gallery/confirm-delete";
import { deleteSelection } from "@/components/gallery/file-actions";
import { PlayIcon } from "@/components/icons";
import { PageBar } from "@/components/page-bar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/cn";
import { duplicateWord } from "@grabberx/shared/lib/duplicates";
import type { DuplicateGroup, DuplicateScan, Fingerprinted } from "@grabberx/shared/lib/duplicates";
import { mediaUrl } from "@/lib/media-url";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

const POLL_MS = 500;
/** Groups drawn at once; a library with thousands of copies shows more on request. */
const PAGE = 60;

const files = (count: number) => `${formatCount(count)} ${count === 1 ? "file" : "files"}`;

function groupKey(group: DuplicateGroup): string {
  return group.files.map((file) => file.id).join("\0");
}

/** Finds copies and lookalikes across the library and deletes the spares the user picks. */
export function DuplicatesView({ initial }: { initial: DuplicateScan }) {
  const [scan, setScan] = useState(initial);
  // Per group, the file to keep; the best one until the user picks another.
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{ kept: string; spares: Fingerprinted[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [shown, setShown] = useState(PAGE);
  const running = scan.state === "running";

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      void duplicateScanAction().then(setScan, () => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running]);

  async function start() {
    setMessage("");
    setShown(PAGE);
    setScan(await startDuplicateScanAction());
  }

  async function removeSpares() {
    if (!confirm) return;
    setBusy(true);
    // The result can be hours old: the file to keep may have gone since.
    const now = await duplicateScanAction().catch(() => null);
    const group = now?.state === "done" ? now.groups.find((each) => each.files.some((file) => file.id === confirm.kept)) : undefined;
    const there = new Set(group?.files.map((file) => file.id));
    if (!confirm.spares.every((file) => there.has(file.id))) {
      if (now) setScan(now);
      setBusy(false);
      setConfirm(null);
      setMessage(now ? "These files have changed since they were compared. Nothing was deleted." : "Deleting didn't work.");
      return;
    }
    const gone: string[] = [];
    let problem: string | undefined;
    const byAccount = new Map<string, Fingerprinted[]>();
    for (const file of confirm.spares) byAccount.set(file.account, [...(byAccount.get(file.account) ?? []), file]);
    for (const [account, list] of byAccount) {
      const outcome = await deleteSelection(account, list.map((file) => file.path)).catch(() => ({ deleted: [] as string[], error: "Deleting didn't work." }));
      const deleted = new Set(outcome.deleted);
      for (const file of list) if (deleted.has(file.path)) gone.push(file.id);
      problem = outcome.error ?? problem;
    }
    if (gone.length > 0) {
      await forgetDuplicatesAction(gone).catch(() => undefined);
      setScan(await duplicateScanAction());
    }
    setBusy(false);
    setConfirm(null);
    setMessage(problem ?? `Deleted ${files(gone.length)}`);
  }

  const groups = scan.state === "done" ? scan.groups : [];
  const spare = groups.reduce((sum, group) => sum + group.spare, 0);
  const recycle = typeof window !== "undefined" && Boolean(window.gatherShell);

  return (
    <>
      <PageBar start={<BackToLibrary />}>
        {scan.state === "idle" ? null : (
          <Button loading={running} disabled={running} onClick={() => void start()}>
            Look again
          </Button>
        )}
      </PageBar>
      <div>
        <h1 className="m-0 text-display">Duplicates</h1>
        {/* One line whatever the state, so the groups below never move when it changes. */}
        <p className="m-0 min-h-[1lh] text-ink-2 tabular-nums" aria-live="polite">
            {scan.state === "idle"
              ? ""
              : scan.state === "running"
                ? scan.total === 0
                  ? "Listing the library…"
                  : `Checking ${formatCount(scan.done)} of ${files(scan.total)}…`
                : scan.state === "failed"
                  ? scan.error
                  : groups.length === 0
                    ? `No duplicates among ${files(scan.files)}.`
                    : `${formatCount(groups.length)} ${groups.length === 1 ? "group" : "groups"} among ${files(scan.files)}. Deleting the spares frees ${formatBytes(spare)}.`}
        </p>
      </div>

      {scan.state === "idle" ? (
        <EmptyState
          title="Find what is saved more than once"
          action={
            <Button variant="primary" onClick={() => void start()}>
              Find duplicates
            </Button>
          }
        >
          Looks through every account for the same file, and for photos and videos saved again at another size or quality.
        </EmptyState>
      ) : null}

      <p role="status" className="m-0 min-h-[18px] text-small text-ink-2">
        {message}
      </p>

      <ul className="m-0 flex list-none flex-col gap-6 p-0">
        {groups.slice(0, shown).map((group) => {
          const key = groupKey(group);
          const kept = keep[key] ?? group.files[0]!.id;
          const spares = group.files.filter((file) => file.id !== kept);
          return (
            <li key={key} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-medium">{duplicateWord(group)}</span>
                <span className="text-small text-ink-2 tabular-nums">
                  {files(group.files.length)} · {formatBytes(spares.reduce((sum, file) => sum + file.size, 0))} to free
                </span>
                <Button size="sm" variant="danger" className="ml-auto" disabled={busy} onClick={() => setConfirm({ kept, spares })}>
                  Delete the other {spares.length === 1 ? "one" : formatCount(spares.length)}
                </Button>
              </div>
              <div role="radiogroup" aria-label="File to keep" className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
                {group.files.map((file) => (
                  <Candidate key={file.id} file={file} kept={file.id === kept} onKeep={() => setKeep((current) => ({ ...current, [key]: file.id }))} />
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {groups.length > shown ? (
        <Button className="self-start" onClick={() => setShown((count) => count + PAGE)}>
          Show more groups
        </Button>
      ) : null}

      <ConfirmDelete
        open={confirm !== null}
        title={confirm ? `Delete ${files(confirm.spares.length)}?` : ""}
        body={confirm ? deleteBody(confirm.spares.length, recycle) : ""}
        busy={busy}
        tone="page"
        onCancel={() => setConfirm(null)}
        onConfirm={() => void removeSpares()}
      />
    </>
  );
}

function Candidate({ file, kept, onKeep }: { file: Fingerprinted; kept: boolean; onKeep: () => void }) {
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        role="radio"
        aria-checked={kept}
        aria-label={`Keep ${file.account}/${file.path}`}
        onClick={onKeep}
        className={cn(
          "relative block aspect-square w-full overflow-hidden rounded-[10px] bg-sunken outline-offset-2",
          kept ? "outline-2 outline-link" : "opacity-80 hover:opacity-100",
        )}
      >
        {file.kind === "video" ? <PlayIcon className="absolute inset-0 m-auto size-5 text-ink-2" /> : null}
        {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails come from our own route */}
        <img src={mediaUrl(file.account, "", file.path, 240)} alt="" loading="lazy" decoding="async" draggable={false} className="absolute inset-0 size-full object-cover" />
        {kept ? <span className="absolute top-1.5 left-1.5 rounded-sm bg-primary px-1.5 text-small font-medium text-on-primary">Keep</span> : null}
      </button>
      <Link href={`/library/${encodeURIComponent(file.account)}?file=${encodeURIComponent(file.path)}`} className="truncate text-small hover:underline">
        {file.account}
      </Link>
      <span className="truncate text-small text-ink-2 tabular-nums" title={name}>
        {[file.width && file.height ? `${file.width} × ${file.height}` : null, formatBytes(file.size)].filter(Boolean).join(" · ")}
      </span>
    </div>
  );
}
