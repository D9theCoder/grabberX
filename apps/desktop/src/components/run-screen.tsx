"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useState, useTransition } from "react";
import type { KeyboardEvent } from "react";
import { accountHint, checkCookies, openLinkAction, runAgain, startRun } from "@/app/actions";
import type { LibraryRow } from "@/app/library/library-data";
import { AccountField } from "@/components/download/account-field";
import { DisclosureRow } from "@/components/download/disclosure-row";
import { DownloadOptions } from "@/components/download/download-options";
import { RecentAccounts } from "@/components/download/recent-accounts";
import { RunView } from "@/components/download/run-view";
import { useLibraryAccounts } from "@/components/download/use-library-accounts";
import type { LibraryAccount } from "@/components/download/use-library-accounts";
import { GlassDateReel } from "@/components/liquid-glass/glass-date-reel";
import { useGlass } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { CommandBlock } from "@/components/ui/command-block";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useRunStream } from "@/components/use-run-stream";
import { isTerminalStatus } from "@/components/run-stream-reducer";
import { buildCommand, formatCommand, parallelBlock, workerCount } from "@grabberx/shared/lib/command";
import { cn } from "@/lib/cn";
import { accountOfLink, DOWNLOAD_LINK_EVENT } from "@/lib/account-input";
import { browserLabel, cookieNotice, cookieSiteLabel } from "@/lib/cookie-check";
import type { CookieCheckKind } from "@/lib/cookie-check";
import { changedAdvancedKeys, DATE_OPTIONS, datePresetRange } from "@grabberx/shared/lib/form-helpers";
import type { DatePreset } from "@grabberx/shared/lib/form-helpers";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import { linkProblem, openingText, OWNER_TEXT } from "@grabberx/shared/lib/open-link";
import type { OpenedLink } from "@grabberx/shared/lib/open-link";
import type { SharedLink } from "@grabberx/shared/lib/shared-link";
import { fieldOfLink, linkToOpen, onePostOf, personOf, readField, typedInto } from "@grabberx/shared/lib/typed-link";
import type { TakenField } from "@grabberx/shared/lib/typed-link";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { baseOfDisambiguated, takenBy } from "@grabberx/shared/lib/site-split";
import { FOLDER_PATTERN, folderNameFor, siteDef, validateAccount } from "@grabberx/shared/lib/sites";
import { MEDIA_OPTIONS } from "@grabberx/shared/lib/update-take";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import { CONTENT_LABELS, contentChoices, contentFor, contentHint, defaultContent, toggled, withContent } from "@grabberx/shared/lib/stories";
import type { AccountHint, Advanced, Content, JobSpec, Layout, Media, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { notifyRunsChanged, RUNS_CHANGED_EVENT } from "@/lib/task-list";
import { fetchTasks } from "@/components/use-tasks";

const CAUGHT_UP_AFTER = 20;
const HINT_DEBOUNCE_MS = 300;
/** How often a waiting run reads its place in the queue again (the sidebar's busy rate). */
const QUEUE_POLL_MS = 2000;

function ordinal(count: number): string {
  return count === 2 ? "second" : count === 3 ? "third" : `${count}th`;
}

function hintText(hint: AccountHint, now: number): string | null {
  switch (hint.kind) {
    case "exists": {
      const size = hint.bytes === undefined ? "" : `, ${formatBytes(hint.bytes)}`;
      const lastRun = hint.lastRunAt ? `, last run ${formatRelative(hint.lastRunAt, new Date(now))}` : "";
      const prefix = hint.collidedWith ? `✓ On disk in ${hint.folder}/` : "✓ On disk";
      return `${prefix} · ${formatCount(hint.files)} ${hint.files === 1 ? "file" : "files"}${size}${lastRun}`;
    }
    case "new":
      return hint.collidedWith
        ? `${hint.collidedWith.folder}/ is ${takenBy(hint.collidedWith, hint.folder)} · will create ${hint.folder}/`
        : `New account · will create ${hint.folder}/`;
    case "active":
      return "A run for this account is in progress.";
    case "invalid":
      return hint.message;
    default:
      return null;
  }
}

/** The form for an account of the library. One whose folder isn't named after it keeps its account and its place. */
function ofLibrary(picked: { folder: string; site?: SiteId; account?: string }, fallback: SiteId) {
  const site = picked.site ?? fallback;
  // "alice_instagram" is Instagram's alice beside another alice: the folder's name is no username.
  const account = picked.account ?? baseOfDisambiguated(picked.folder, site) ?? picked.folder;
  const named = folderNameFor({ site, account }).toLowerCase() === picked.folder.toLowerCase();
  return { site, account, folder: named ? "" : picked.folder };
}

interface RunScreenProps {
  settings: Settings;
  galleryDlFound: boolean;
  initialRunId: string | null;
  /** Prefills the account field, e.g. from the Library's "Download with options". */
  initialAccount: string;
  /** A link pasted or dropped on another page, to fill the form in with. */
  initialLink?: string;
  rows: LibraryRow[];
  now: number;
}

export function RunScreen({
  settings,
  galleryDlFound,
  initialRunId,
  initialAccount,
  initialLink,
  rows,
  now,
}: RunScreenProps) {
  const [fromLink] = useState(() => (initialLink ? accountOfLink(initialLink) : null));
  const [fromLibrary] = useState(() => {
    const entry = rows.find((row) => row.entry.folder === initialAccount)?.entry;
    return entry && (entry.site || entry.account) ? ofLibrary(entry, "x") : null;
  });
  const glass = useGlass();
  const [spec, setSpec] = useState<JobSpec>(() => {
    const site = (fromLink ?? fromLibrary)?.site;
    return { ...createDefaultSpec(settings), ...(site ? { site } : {}) };
  });
  // As chosen: a site that has none of it leaves it out, and going back to one that does brings it back.
  const [content, setContent] = useState<Content[]>(() => fromLink?.content ?? defaultContent(settings.storyUpdates));
  const [accountInput, setAccountInput] = useState(fromLink?.input ?? fromLibrary?.account ?? initialAccount);
  const [link, setLink] = useState<SharedLink | null>(fromLink?.link ?? null);
  const [onlyPost, setOnlyPost] = useState(true);
  const [asking, setAsking] = useState<{ url: string; problem?: "gone" | "unreachable"; done?: true } | null>(null);
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [folderOverride, setFolderOverride] = useState(fromLink ? "" : (fromLibrary?.folder ?? ""));
  const [caughtUpChoice, setCaughtUpChoice] = useState<boolean | null>(null);
  const [remote, setRemote] = useState<{ key: string; hint: AccountHint } | null>(null);
  const [hintNonce, setHintNonce] = useState(0);
  const [runId, setRunId] = useState<string | null>(initialRunId);
  // A link that prefills the form wants the form, even while something else is downloading.
  const [showRun, setShowRun] = useState(initialRunId !== null && !initialAccount && !fromLink);
  const [moved, setMoved] = useState(false);
  const accounts = useLibraryAccounts(rows);
  const [queuedAhead, setQueuedAhead] = useState<number | null>(null);
  const [pending, setPending] = useState<"preview" | "download" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cookieCheck, setCookieCheck] = useState<CookieCheckKind | null>(null);
  const [, startSubmit] = useTransition();
  const [runAgainPending, startRunAgain] = useTransition();

  const stream = useRunStream(runId);

  const field = readField({ site: spec.site, input: accountInput, link });
  const site = siteDef(field.site);
  // A share link, or a post that names no account: the site is asked, and the form then shows what it said.
  const toOpen = linkToOpen(field);
  const toOpenUrl = toOpen?.url ?? null;
  const onOpened = useEffectEvent((url: string, opened: OpenedLink) => {
    setAsking(opened.ok ? { url, done: true } : { url, problem: opened.reason });
    if (opened.ok) take(fieldOfLink(opened.link), onlyPost);
  });
  useEffect(() => {
    if (toOpenUrl === null) return;
    let left = false;
    // A link typed by hand grows letter by letter.
    const timer = setTimeout(() => {
      setAsking({ url: toOpenUrl });
      void openLinkAction(toOpenUrl)
        .catch((): OpenedLink => ({ ok: false, reason: "unreachable" }))
        .then((opened) => !left && onOpened(toOpenUrl, opened));
    }, HINT_DEBOUNCE_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [toOpenUrl]);
  const reply = toOpen && asking?.url === toOpen.url ? asking : null;
  const unopened = toOpen?.share === true;
  const linkError = unopened && reply?.problem ? linkProblem(toOpen.url, reply.problem) : undefined;
  const linkLine = toOpen && !reply?.problem && !reply?.done ? (toOpen.share ? openingText(toOpen.url) : OWNER_TEXT) : null;

  const validation = accountInput.trim() ? (unopened ? ({ ok: true, account: toOpen.url } as const) : validateAccount(field.site, field.input)) : null;
  const account = validation?.ok ? validation.account : "";
  const accountError = validation && !validation.ok ? validation.message : undefined;

  const folderTrimmed = folderOverride.trim();
  const folderError =
    folderTrimmed && (!FOLDER_PATTERN.test(folderTrimmed) || folderTrimmed.endsWith("."))
      ? "Use 1–64 letters, numbers, dots, dashes or _."
      : undefined;

  // What the run asks for: one post, by its id or its address, or the account. A share link is a page until it is open.
  const post = unopened ? null : onePostOf(field.link, onlyPost);
  const target: Pick<JobSpec, "site" | "account"> & Partial<Pick<JobSpec, "postId" | "folder">> = unopened
    ? { site: "url", account }
    : (account && post) || { site: field.site, account };
  const askedFolder = folderTrimmed || target.folder || "";
  const hintKey = `${target.site}|${target.account}|${askedFolder}`;
  const hint: AccountHint | null = account && remote?.key === hintKey ? remote.hint : null;

  useEffect(() => {
    // Nobody knows yet whose album a share link is for.
    if (!target.account || unopened) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await accountHint({ site: target.site, account: target.account, folder: askedFolder || undefined });
      if (!cancelled) setRemote({ key: hintKey, hint: result });
    }, HINT_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [target.site, target.account, askedFolder, unopened, hintKey, hintNonce]);

  const defaultCaughtUp = hint?.kind === "exists";
  const caughtUp = caughtUpChoice ?? defaultCaughtUp;

  const layout: Layout = hint && "resolvedLayout" in hint ? hint.resolvedLayout : { kind: "byType" };

  // A count chosen for a site that allows it stays in the form, but a blocked run never carries it.
  const parallelReason = parallelBlock({ ...spec, ...target, layout });
  const parallel = parallelReason === null && !post ? spec.advanced.parallel : undefined;

  const autoFolder =
    !folderTrimmed && (hint?.kind === "new" || hint?.kind === "exists") && hint.collidedWith
      ? hint.folder
      : undefined;

  const taken = contentFor(field.site, content);
  // One post is a post or a story by itself, so there is nothing to choose.
  const choices = post ? [] : contentChoices(field.site);
  const whole: JobSpec = {
    ...spec,
    ...target,
    layout,
    folder: folderError ? undefined : folderTrimmed || autoFolder || target.folder,
    advanced: { ...spec.advanced, parallel, abortAfterSkipped: caughtUp && !post ? CAUGHT_UP_AFTER : undefined },
  };
  const effectiveSpec: JobSpec = post || unopened ? whole : withContent(whole, taken);

  const previewAccount = target.account || (field.site === "url" ? "https://example.com/" : site.placeholder);
  const previewSpec: JobSpec = { ...effectiveSpec, account: previewAccount };
  const steps = buildCommand(previewSpec, settings).map((step) => ({
    label: step.label,
    command: formatCommand(step.argv),
  }));

  const dateError =
    datePreset === "custom" && spec.dateFrom && spec.dateTo && spec.dateFrom > spec.dateTo
      ? "Start date is after end date."
      : undefined;

  let reason: string | null = null;
  if (!galleryDlFound) reason = "gallery-dl not found, check Settings";
  else if (!accountInput.trim()) reason = "Enter an account first";
  else if (unopened && linkLine) reason = linkLine;
  else if (linkError && reply?.problem === "gone") reason = linkError;
  else if (accountError) reason = "Fix the account first";
  else if (hint?.kind === "reserved") reason = "Choose a different folder name in Options → Folder name";
  else if (hint?.kind === "invalid") reason = hint.message;
  else if (folderError) reason = "Fix the folder name first";
  else if (dateError) reason = dateError;

  const advancedChanged =
    changedAdvancedKeys({ ...spec.advanced, parallel }, settings.cookies).length +
    (folderTrimmed ? 1 : 0) +
    (caughtUp !== defaultCaughtUp ? 1 : 0);

  const run = stream.run;
  const runTerminal = run !== undefined && run.id === runId && isTerminalStatus(run.status);

  // A finished run changes what is known of the account it was for.
  const endedRun = runTerminal ? runId : null;
  const [hintAskedAfter, setHintAskedAfter] = useState<string | null>(null);
  if (endedRun !== hintAskedAfter) {
    setHintAskedAfter(endedRun);
    if (endedRun !== null) setHintNonce((count) => count + 1);
  }

  // When the displayed run finishes or is stopped, advance the panel to the next running/queued job
  // automatically so the user doesn't have to reload the page to see the rest of the queue.
  useEffect(() => {
    let cancelled = false;

    async function pickNextActive() {
      const next = (await fetchTasks())?.[0];
      if (!next || next.id === runId || cancelled) return;
      setRunId(next.id);
      setQueuedAhead(next.position > 0 ? next.position : null);
    }

    if (runTerminal) void pickNextActive();

    const onRunsChanged = () => {
      if (!runId || runTerminal) void pickNextActive();
    };
    window.addEventListener(RUNS_CHANGED_EVENT, onRunsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(RUNS_CHANGED_EVENT, onRunsChanged);
    };
  }, [runId, runTerminal]);

  // The runs ahead finish without telling this panel, so while the shown run waits its place is read again now and then.
  const waiting = run?.status === "queued" && run.id === runId;
  useEffect(() => {
    if (!waiting || !runId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function readPosition() {
      const task = (await fetchTasks())?.find((entry) => entry.id === runId);
      if (task && task.position > 0 && !cancelled) setQueuedAhead(task.position);
      if (!cancelled) timer = setTimeout(readPosition, QUEUE_POLL_MS);
    }
    timer = setTimeout(readPosition, QUEUE_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [waiting, runId]);

  const accountHasActiveRun = hint?.kind === "active";
  const queuedNote =
    run?.status === "queued" && queuedAhead !== null
      ? `Queued · ${formatCount(queuedAhead)} ahead`
      : null;

  function patchSpec(patch: Partial<JobSpec>) {
    setSpec((current) => ({ ...current, ...patch }));
  }

  function onAccountInput(raw: string) {
    take(typedInto(spec.site, accountInput, raw));
  }

  function take(taken: TakenField, only = true) {
    patchSpec({ site: taken.site });
    if (taken.content) setContent(taken.content);
    setAccountInput(taken.input);
    setLink(taken.link);
    setOnlyPost(only);
  }

  const onLink = useEffectEvent((url: string) => {
    const linked = accountOfLink(url);
    if (!linked) return;
    onNew();
    take(linked);
  });
  useEffect(() => {
    const listen = (event: Event) => onLink((event as CustomEvent<string>).detail);
    window.addEventListener(DOWNLOAD_LINK_EVENT, listen);
    return () => window.removeEventListener(DOWNLOAD_LINK_EVENT, listen);
  }, []);

  function onDatePreset(preset: DatePreset) {
    setDatePreset(preset);
    patchSpec({ dateFrom: undefined, dateTo: undefined, ...datePresetRange(preset, new Date()) });
  }

  // Runs beside the run request, never in front of it: the warning appears when it arrives, and
  // the run still starts because public accounts work without a login.
  function probeCookies() {
    if (spec.advanced.cookies.browser === "none" || !account) return;
    void checkCookies({ site: target.site, account: target.account, cookies: spec.advanced.cookies })
      .then((result) => {
        if (result.ok) setCookieCheck(result.data.kind);
      })
      .catch(() => undefined);
  }

  function onStarted(result: Awaited<ReturnType<typeof startRun>>) {
    if (!result.ok) return setError(result.error);
    setRunId(result.data.runId);
    setQueuedAhead(result.data.position);
    show(true);
    notifyRunsChanged();
  }

  function submit(simulate: boolean) {
    if (reason !== null || pending !== null) return;
    setError(null);
    setCookieCheck(null);
    probeCookies();
    setPending(simulate ? "preview" : "download");
    startSubmit(async () => {
      onStarted(await startRun({ ...effectiveSpec, simulate }));
      setPending(null);
    });
  }

  function onRunAgain() {
    if (!run) return;
    startRunAgain(async () => onStarted(await runAgain(run.id)));
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !showRun) {
      event.preventDefault();
      submit(false);
    }
  }

  function show(next: boolean) {
    setShowRun(next);
    setMoved(true);
    window.scrollTo({ top: 0 });
  }

  function onNew() {
    setAccountInput("");
    setLink(null);
    setOnlyPost(true);
    setFolderOverride("");
    setContent(defaultContent(settings.storyUpdates));
    setCaughtUpChoice(null);
    setError(null);
    setCookieCheck(null);
    show(false);
  }

  function onPick(picked: LibraryAccount) {
    const known = ofLibrary(picked, spec.site);
    patchSpec({ site: known.site });
    setAccountInput(known.account);
    setLink(null);
    setFolderOverride(known.folder);
  }

  const cookieMessage = cookieCheck
    ? cookieNotice(cookieCheck, {
        browser: browserLabel(spec.advanced.cookies.browser),
        site: cookieSiteLabel(field.site),
      })
    : null;
  const cookieWarning = cookieMessage ? (
    <Notice
      tone="warning"
      action={
        cookieCheck === "unreadable" ? (
          <Link href="/settings" className="font-medium text-link hover:underline">
            Open Settings
          </Link>
        ) : undefined
      }
    >
      {cookieMessage}
    </Notice>
  ) : undefined;

  const workers = workerCount(previewSpec);
  const hintLine = hint ? hintText(hint, now) : null;
  const background = run && run.id === runId && isActiveStatus(run.status) ? run : null;
  // An empty form needs no explanation: the field itself says what is missing.
  const blockedBy = reason && accountInput.trim() ? reason : !galleryDlFound ? reason : null;

  return (
    <main onKeyDown={onKeyDown} className="px-5 pt-14 pb-12 sm:px-7">
      {!galleryDlFound ? (
        <Notice
          tone="danger"
          className="mx-auto mb-8 w-full max-w-150"
          action={
            <Link href="/settings?tab=downloads" className="font-medium text-link hover:underline">
              Set the path
            </Link>
          }
        >
          gallery-dl wasn&apos;t found at {settings.galleryDlPath}.
        </Notice>
      ) : null}

      {showRun && runId ? (
        <div key={runId} className={moved ? "motion-fade-in" : undefined}>
          <RunView
            runId={runId}
            stream={stream}
            accounts={accounts}
            galleryDlPath={settings.galleryDlPath}
            queuedNote={queuedNote}
            error={error}
            notice={cookieWarning}
            runAgainPending={runAgainPending}
            onRunAgain={onRunAgain}
            onNew={onNew}
          />
        </div>
      ) : (
        <div className={cn("mx-auto w-full max-w-150", moved && "motion-fade-in")}>
          <div className="flex flex-col">
            <h1 className="m-0 mb-6 text-center text-display text-balance">Download from an account</h1>

            <AccountField
              site={field.site}
              value={accountInput}
              accounts={accounts}
              error={linkError ?? accountError ?? (hint?.kind === "reserved" ? `"${hint.folder}" is a folder the app uses. Set another name under Options.` : undefined)}
              hint={
                linkLine ? (
                  linkLine
                ) : hintLine ? (
                  <>
                    {hintLine}
                    {accountHasActiveRun ? (
                      <>
                        {" "}
                        <button type="button" onClick={() => show(true)} className="text-link hover:underline">
                          View run
                        </button>
                      </>
                    ) : null}
                  </>
                ) : undefined
              }
              onSite={(next: SiteId) => {
                patchSpec({ site: next });
                setLink(null);
              }}
              onInput={onAccountInput}
              onPick={onPick}
            />

            {field.link?.post ? (
              <Group className="mt-1 mb-3">
                {field.link.account ? (
                  <Switch
                    className="min-h-11.5 px-3.5"
                    label="Only this post"
                    hint={onlyPost ? `Downloads this post only, into ${folderNameFor(previewSpec)}/.` : `Downloads every post from ${personOf(field.link.account)}.`}
                    checked={onlyPost}
                    onChange={setOnlyPost}
                  />
                ) : (
                  <Row label="One post" hint={`Downloads this post only, into ${folderNameFor(previewSpec)}/.`}>
                    {null}
                  </Row>
                )}
              </Group>
            ) : null}

            <Group className="mt-2">
              <Row label="Media">
                <Segmented
                  label="Media"
                  value={spec.media}
                  onChange={(media) => patchSpec({ media: media as Media })}
                  options={MEDIA_OPTIONS}
                />
              </Row>
              {choices.length > 1
                ? choices.map((kind) => {
                    const hint = contentHint(kind, field.site, spec.advanced.cookies.browser !== "none");
                    const on = taken.includes(kind);
                    return (
                      <Switch
                        key={kind}
                        className="min-h-11.5 px-3.5"
                        label={CONTENT_LABELS[kind]}
                        hint={hint?.text}
                        hintTone={on && hint?.warns ? "danger" : "default"}
                        checked={on}
                        disabled={on && taken.length === 1}
                        onChange={(next) => setContent(toggled(taken, kind, next))}
                      />
                    );
                  })
                : null}
              <Row label="Posted" hint={dateError} hintTone="danger">
                <Select label="Posted" value={datePreset} onChange={onDatePreset} options={DATE_OPTIONS} />
              </Row>
              {datePreset === "custom" ? (
                <Row label="Between" stacked={glass}>
                  {(["dateFrom", "dateTo"] as const).map((key) =>
                    glass ? (
                      <div key={key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                        <span className="text-small text-ink-2">{key === "dateFrom" ? "From" : "To"}</span>
                        <GlassDateReel
                          mode="date"
                          aria-label={key === "dateFrom" ? "From" : "To"}
                          value={spec[key] ?? null}
                          onValueChange={(next) => patchSpec({ [key]: next || undefined })}
                        />
                      </div>
                    ) : (
                      <input
                        key={key}
                        type="date"
                        aria-label={key === "dateFrom" ? "From" : "To"}
                        value={spec[key] ?? ""}
                        onChange={(event) => patchSpec({ [key]: event.target.value || undefined })}
                        className="h-control-sm min-w-0 rounded-sm border border-line-strong bg-surface px-2 text-ink"
                      />
                    ),
                  )}
                </Row>
              ) : null}
              <DisclosureRow label="Options" summary={advancedChanged > 0 ? `${advancedChanged} changed` : "Defaults"}>
                <DownloadOptions
                  advanced={spec.advanced}
                  onChange={(patch: Partial<Advanced>) => patchSpec({ advanced: { ...spec.advanced, ...patch } })}
                  cookiesDefault={settings.cookies}
                  supportsSize={site.supportsSize}
                  isX={field.site === "x"}
                  parallelBlock={parallelReason}
                  folder={folderOverride}
                  folderError={folderError}
                  onFolderChange={setFolderOverride}
                  caughtUp={caughtUp}
                  caughtUpChanged={caughtUp !== defaultCaughtUp}
                  onCaughtUpChange={setCaughtUpChoice}
                  onCaughtUpReset={() => setCaughtUpChoice(null)}
                />
              </DisclosureRow>
              <DisclosureRow label="Terminal command" summary="">
                <div className="p-3">
                  {steps.length === 1 ? (
                    <CommandBlock label="gallery-dl command" command={steps[0]!.command} />
                  ) : (
                    <CommandBlock steps={steps} />
                  )}
                  {workers > 1 ? (
                    <p className="mt-2 mb-0 text-small text-ink-2">
                      Runs as {workers} processes at once. Each adds <code className="font-mono text-code">--range i::{workers}</code>{" "}
                      to take every {ordinal(workers)} file, and keeps its unfinished files in its own folder.
                    </p>
                  ) : null}
                </div>
              </DisclosureRow>
            </Group>
          </div>
          {/* Right under the form, and never out of reach: with long options it stays at the bottom of the window, over a fade. */}
          <div
            data-download-bar
            className="sticky bottom-0 z-10 -mx-2 flex flex-col gap-2 bg-paper px-2 mt-4 pt-1 pb-2 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-linear-to-t before:from-paper before:to-transparent"
          >
            <div className="flex flex-wrap justify-center gap-2.5">
              <Button size="lg" disabled={reason !== null || pending !== null} loading={pending === "preview"} onClick={() => submit(true)}>
                Preview files
              </Button>
              <Button
                size="lg"
                variant="primary"
                title="Ctrl+Enter"
                disabled={reason !== null || pending !== null}
                loading={pending === "download"}
                onClick={() => submit(false)}
              >
                {accountHasActiveRun ? "Queue" : "Download"}
              </Button>
            </div>
            {/* One kept line for why the buttons are off and what is downloading, so the covers below stay put. */}
            <div className="min-h-4 text-center text-small text-ink-2">
              {blockedBy ? <p className="m-0">{blockedBy}</p> : null}
              {background ? (
                <p className="m-0 tabular-nums">
                  {background.status === "queued" ? "Queued: " : "Downloading "}
                  {folderNameFor(background.spec)}, {formatCount(stream.counts.saved)} saved.{" "}
                  <button type="button" onClick={() => show(true)} className="text-link hover:underline">
                    Show progress
                  </button>
                </p>
              ) : null}
            </div>
            {error ? <Notice tone="danger">{error}</Notice> : null}
            {cookieWarning}
          </div>
          <RecentAccounts accounts={accounts} now={now} onPick={onPick} />
        </div>
      )}
    </main>
  );
}
