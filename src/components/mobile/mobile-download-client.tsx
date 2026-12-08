"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { MoreIcon } from "@/components/icons";
import { useMobileDownloads } from "@/components/mobile/mobile-runs-list";
import { HEADER_BUTTON, PHONE_HEADER } from "@/components/mobile/phone/account-screen";
import { PhoneDownloadForm } from "@/components/mobile/phone/download-form";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { PhoneRunList } from "@/components/mobile/phone/run-rows";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import { Button } from "@/components/ui/button";
import { StackedText } from "@/components/ui/stacked-text";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { parallelBlock } from "@/lib/command";
import { changedAdvancedKeys, datePresetRange } from "@/lib/form-helpers";
import type { DatePreset } from "@/lib/form-helpers";
import { FOLDER_PATTERN, folderNameFor, followLink, siteDef, validateAccount } from "@/lib/sites";
import { isActiveStatus } from "@/lib/run-copy";
import { createDefaultSpec } from "@/lib/spec";
import type { AccountHint, Advanced, JobSpec, Layout, Settings, SiteId } from "@/lib/spec";
import { parseXPostUrl } from "@/lib/x-url";

// Same values as the desktop Run screen, so a run started from the phone behaves like one started at the PC.
const CAUGHT_UP_AFTER = 20;
const HINT_DEBOUNCE_MS = 300;
const RECENT_FINISHED = 3;

export type MobileRunDefaults = Pick<Settings, "defaultMedia" | "cookies">;

interface MobileDownloadClientProps {
  defaults: MobileRunDefaults;
  initialSite?: SiteId;
  initialAccount?: string;
}

function xPostOf(raw: string) {
  const trimmed = raw.trim();
  return parseXPostUrl(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
}

export function MobileDownloadClient({ defaults, initialSite, initialAccount = "" }: MobileDownloadClientProps) {
  const { loaded, canDownload, runs, loadError, startDownload } = useMobileDownloads();
  const [menu, setMenu] = useState(false);
  const [now, setNow] = useState(0);
  const [spec, setSpec] = useState<JobSpec>(() => ({
    ...createDefaultSpec(defaults),
    site: initialSite ?? "x",
  }));
  const [accountInput, setAccountInput] = useState(() => {
    const site = initialSite ?? "x";
    const parsed = initialAccount && site !== "url" ? validateAccount(site, initialAccount) : null;
    return parsed?.ok ? parsed.account : initialAccount;
  });
  const [postId, setPostId] = useState<string | null>(() =>
    (initialSite ?? "x") === "x" && initialAccount ? (xPostOf(initialAccount)?.postId ?? null) : null,
  );
  const [onlyPost, setOnlyPost] = useState(true);
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [folderOverride, setFolderOverride] = useState("");
  const [caughtUpChoice, setCaughtUpChoice] = useState<boolean | null>(null);
  const [remoteHint, setRemoteHint] = useState<{ key: string; hint: AccountHint } | null>(null);
  const [pending, setPending] = useState<"preview" | "download" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startedNote, setStartedNote] = useState<string | null>(null);

  const site = siteDef(spec.site);
  const validation = accountInput.trim() ? validateAccount(spec.site, accountInput) : null;
  const account = validation?.ok ? validation.account : "";
  const accountError = validation && !validation.ok ? validation.message : undefined;

  const folderTrimmed = folderOverride.trim();
  const folderError =
    folderTrimmed && (!FOLDER_PATTERN.test(folderTrimmed) || folderTrimmed.endsWith("."))
      ? "Use 1–64 letters, numbers, dots, dashes or _."
      : undefined;

  const hintKey = `${spec.site}|${account}|${folderTrimmed}`;
  const hint: AccountHint | null = account && remoteHint?.key === hintKey ? remoteHint.hint : null;

  useEffect(() => {
    if (!account) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const query = new URLSearchParams({ site: spec.site, account });
      if (folderTrimmed) query.set("folder", folderTrimmed);
      try {
        const response = await fetch(`/m/api/downloads/hint?${query}`, { cache: "no-store" });
        const body = (await response.json().catch(() => null)) as { hint?: AccountHint } | null;
        if (!cancelled && body?.hint) setRemoteHint({ key: hintKey, hint: body.hint });
      } catch {
        // The hint is a convenience; the run still validates on the PC.
      }
    }, HINT_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [spec.site, account, folderTrimmed, hintKey]);

  const singlePost = spec.site === "x" && postId !== null && onlyPost;
  const defaultCaughtUp = hint?.kind === "exists";
  const caughtUp = caughtUpChoice ?? defaultCaughtUp;

  const layout: Layout = hint && "resolvedLayout" in hint ? hint.resolvedLayout : { kind: "byType" };
  const parallelReason = parallelBlock({ ...spec, account, layout });
  const parallel = parallelReason === null ? spec.advanced.parallel : undefined;

  const effectiveSpec: JobSpec = {
    ...spec,
    account,
    layout,
    ...(singlePost && postId ? { postId } : {}),
    folder: folderError ? undefined : folderTrimmed || undefined,
    advanced: {
      ...spec.advanced,
      parallel,
      abortAfterSkipped: caughtUp && !singlePost ? CAUGHT_UP_AFTER : undefined,
    },
  };

  const previewAccount = account || (spec.site === "url" ? "https://example.com/" : site.placeholder);
  const folderName = folderNameFor({ ...effectiveSpec, account: previewAccount });

  const dateError =
    datePreset === "custom" && spec.dateFrom && spec.dateTo && spec.dateFrom > spec.dateTo
      ? "Start date is after end date."
      : undefined;

  let reason: string | null = null;
  // A PC that didn't answer has not refused anything.
  const refused = loaded && !loadError && !canDownload;
  if (loaded && !canDownload) reason = loadError ?? 'Turn on "Can start downloads" for this phone in Settings on the PC.';
  else if (!accountInput.trim()) reason = "Enter an account first";
  else if (accountError) reason = "Fix the account first";
  else if (hint?.kind === "reserved") reason = "Choose a different folder name in Options → Folder name";
  else if (folderError) reason = "Fix the folder name first";
  else if (dateError) reason = dateError;

  const advancedChanged =
    changedAdvancedKeys({ ...spec.advanced, parallel }, defaults.cookies).length +
    (folderTrimmed ? 1 : 0) +
    (caughtUp !== defaultCaughtUp ? 1 : 0);

  function patchSpec(patch: Partial<JobSpec>) {
    setSpec((current) => ({ ...current, ...patch }));
  }

  function resetNotes() {
    setError(null);
    setStartedNote(null);
  }

  function onSite(next: SiteId) {
    resetNotes();
    setPostId(null);
    patchSpec({ site: next });
  }

  function onAccountInput(raw: string) {
    resetNotes();
    // A paste arrives all at once; typing a link letter by letter must not switch sites halfway.
    const followed = raw.length - accountInput.length > 1 ? followLink(spec.site, raw) : null;
    const target = followed?.site ?? spec.site;
    setPostId(target === "x" ? (xPostOf(raw)?.postId ?? null) : null);
    if (followed) {
      patchSpec({ site: followed.site });
      setAccountInput(followed.account);
      return;
    }
    const parsed = spec.site !== "url" && /[/.]/.test(raw) ? validateAccount(spec.site, raw) : null;
    setAccountInput(parsed?.ok ? parsed.account : raw);
  }

  function onDatePreset(preset: DatePreset) {
    setDatePreset(preset);
    if (preset !== "custom") patchSpec({ dateFrom: undefined, dateTo: undefined, ...datePresetRange(preset, new Date()) });
  }

  async function submit(simulate: boolean) {
    if (reason !== null || pending !== null || !loaded) return;
    resetNotes();
    setPending(simulate ? "preview" : "download");
    const result = await startDownload({ mode: "run", spec: { ...effectiveSpec, simulate } });
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const what = singlePost ? `post ${postId} from ${folderName}` : folderName;
    setStartedNote(simulate ? `Queued a preview of ${what}.` : `Queued ${what}.`);
  }

  function resetForm() {
    resetNotes();
    setSpec({ ...createDefaultSpec(defaults), site: spec.site });
    setAccountInput("");
    setPostId(null);
    setOnlyPost(true);
    setDatePreset("all");
    setFolderOverride("");
    setCaughtUpChoice(null);
  }

  // Relative times come from the phone's clock once mounted, so the server's first frame still hydrates.
  useEffect(() => {
    setNow(Date.now());
  }, [runs]);

  const activeRuns = runs.filter((run) => isActiveStatus(run.status));
  const recentRuns = [...activeRuns, ...runs.filter((run) => !isActiveStatus(run.status)).slice(0, RECENT_FINISHED)];

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit(false);
  }

  return (
    <main className={TAB_BAR_SPACE}>
      <div className={`${PHONE_HEADER} justify-end`}>
        <button type="button" aria-label="Download options" onClick={() => setMenu(true)} className={HEADER_BUTTON}>
          <MoreIcon className="size-6" strokeWidth={2.5} />
        </button>
      </div>
      <div className="mx-auto flex max-w-xl flex-col gap-4 px-4">
        <div className="flex flex-col">
          <h1 className="m-0 text-display">Download</h1>
          {/* The PC says what this phone may do after the page is drawn, so the answer replaces a line of the same size. */}
          <p className="mt-0.5 mb-0 text-small text-ink-2">
            <StackedText
              current={refused ? "off" : "on"}
              options={[
                { value: "on", text: "Runs on the PC and saves straight into your library." },
                { value: "off", text: "Downloads are off for this phone." },
              ]}
            />
          </p>
        </div>

        <form id="phone-download" onSubmit={onSubmit} className="flex flex-col gap-4">
          <PhoneDownloadForm
            spec={spec}
            accountInput={accountInput}
            accountError={accountError}
            hint={hint}
            onSite={onSite}
            onAccountInput={onAccountInput}
            onMedia={(media) => patchSpec({ media })}
            datePreset={datePreset}
            dateError={dateError}
            onDatePreset={onDatePreset}
            onDates={(dates) => patchSpec(dates)}
            onAdvanced={(patch: Partial<Advanced>) => patchSpec({ advanced: { ...spec.advanced, ...patch } })}
            cookiesDefault={defaults.cookies}
            folderOverride={folderOverride}
            folderError={folderError}
            onFolderChange={setFolderOverride}
            caughtUp={caughtUp}
            caughtUpChanged={caughtUp !== defaultCaughtUp}
            onCaughtUpChange={setCaughtUpChoice}
            onCaughtUpReset={() => setCaughtUpChoice(null)}
            advancedChanged={advancedChanged}
            parallelBlock={parallelReason}
          />

          {spec.site === "x" && postId ? (
            <div className="rounded-lg bg-sunken">
              <Switch
                className="px-3.5"
                label="Only this post"
                hint={
                  onlyPost
                    ? `Downloads post ${postId} only, into ${folderName}/.`
                    : `Downloads every post from @${account || "this account"}.`
                }
                checked={onlyPost}
                onChange={setOnlyPost}
              />
            </div>
          ) : null}
        </form>

        <section aria-labelledby="recent-runs-heading" className="flex flex-col">
          <div className="flex items-center justify-between pl-3.5">
            <h2 id="recent-runs-heading" className="m-0 text-label font-semibold">
              {activeRuns.length > 0 ? "Running now" : "Recent runs"}
            </h2>
            <Link href="/m/history" className="inline-flex min-h-11 items-center px-3.5 text-body text-accent active:opacity-50">
              See all
            </Link>
          </div>
          <PhoneRunList runs={recentRuns} now={now} empty="No downloads yet." />
        </section>
      </div>

      {/* Pinned above the tab bar, so the form's long Advanced section never hides the button. */}
      <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+3.5rem)] z-20 mt-4 border-t border-line bg-paper px-4 py-2">
        <div className="mx-auto flex max-w-xl flex-col gap-1.5">
          <div className="grid grid-cols-[1fr_2fr] gap-2.5">
            <Button
              type="button"
              variant="secondary"
              className="min-h-12 w-full rounded-lg text-body font-semibold"
              loading={pending === "preview"}
              disabled={reason !== null || pending !== null || !loaded}
              onClick={() => void submit(true)}
            >
              Preview files
            </Button>
            <Button
              type="submit"
              form="phone-download"
              variant="primary"
              className="min-h-12 w-full rounded-lg text-body font-semibold"
              loading={pending === "download"}
              disabled={reason !== null || pending !== null || !loaded}
            >
              {hint?.kind === "active" ? "Queue" : "Download"}
            </Button>
          </div>
          {/* One kept place, two lines high, for whatever there is to say. On a short page this bar is not pinned, so
              anything added above the buttons, or a line that appears, would move them. */}
          <p
            role={error || loadError ? "alert" : "status"}
            className={cn("m-0 min-h-9 text-small", error || loadError ? "text-danger" : "text-ink-2")}
          >
            {error ?? loadError ?? startedNote ?? reason}
          </p>
        </div>
      </div>

      <PhoneTabs current="download" />
      {menu ? (
        <PhoneMenu
          label="Download options"
          onClose={() => setMenu(false)}
          groups={[{ title: "Form", items: [{ label: "Clear the form", press: resetForm }] }]}
        />
      ) : null}
    </main>
  );
}
