"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AutoSync } from "@/components/auto-sync";
import { BackToLibrary } from "@/components/back-link";
import { GlassBar } from "@/components/ui/glass";
import { AlbumEnter } from "@/components/gallery/album-transition";
import { Gallery } from "@/components/gallery/gallery";
import { SetAccountDialog } from "@/components/library/set-account-dialog";
import { SplitFolderDialog } from "@/components/library/split-folder-dialog";
import { mixedSiteNames, splitSummaryMessage } from "@grabberx/shared/lib/site-split";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { applyChanges } from "@/lib/gallery-changes";
import { newFilesLabel } from "@/lib/update-check";
import type { AccountChanges, AccountFacts, AccountFiles } from "@/lib/gallery-changes";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import { accountName } from "@grabberx/shared/lib/own-files";
import { siteDef } from "@grabberx/shared/lib/sites";
import { HeaderActions } from "./header-actions";

interface Shown {
  facts: AccountFacts;
  files: AccountFiles;
}

/** One account's page. It is rendered whole once; while it is open it asks only for what changed. */
export function AccountView({
  account,
  initialFile,
  maxZipFiles,
  maxZipBytes,
  ...rendered
}: Shown & { account: string; initialFile?: string; maxZipFiles: number; maxZipBytes: number }) {
  const router = useRouter();
  const [shown, setShown] = useState<Shown>(rendered);
  const [token, setToken] = useState(rendered.files.token);
  const [splitting, setSplitting] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [splitNotice, setSplitNotice] = useState<string | null>(null);
  const [settingAccount, setSettingAccount] = useState(false);
  const [askAccount, setAskAccount] = useState(true);
  const [accountSet, setAccountSet] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  // The server rendered the page again (F5, a deleted file): that is newer than what was pieced together.
  if (token !== rendered.files.token) {
    setToken(rendered.files.token);
    setShown(rendered);
  }
  const current = useRef(shown);
  useEffect(() => {
    current.current = shown;
  }, [shown]);

  const catchUp = useCallback(async (): Promise<boolean> => {
    const from = current.current.files;
    const params = new URLSearchParams({ account, have: from.token });
    const response = await fetch(`/api/library/changes?${params.toString()}`, { cache: "no-store" });
    if (!response.ok) return false;
    const { files: changes, ...facts } = (await response.json()) as AccountChanges;
    const files = applyChanges(from, changes);
    if (!files) return false;
    // A render by the server that came in meanwhile is at least as new.
    setShown((now) => (now.files === from ? { facts, files } : now));
    return true;
  }, [account]);

  const { facts, files } = shown;
  const bytes = files.items.reduce((sum, item) => sum + item.size, 0);
  const updated = facts.lastRunAt ? formatRelative(facts.lastRunAt, new Date(facts.now)) : "";
  const mixedKey = facts.mixedSites && facts.mixedSites.length >= 2 ? `${account}:${facts.mixedSites.join(",")}` : null;
  const canSetAccount = facts.hasLocalFolder && !facts.removed && !facts.websites;
  const showMixedWarning = mixedKey !== null && dismissedKey !== mixedKey;

  return (
    <>
      <AutoSync scope={`account:${account}`} version={facts.version} catchUp={catchUp} />
      <AlbumEnter account={account}>
        <div className="flex flex-col gap-3 px-5 pt-2 pb-4 sm:px-7 glass:pt-3.5">
          <div className="-mb-1 flex min-h-13 flex-wrap items-center justify-between gap-3 glass:mb-2.5 glass:min-h-10">
            <nav aria-label="Breadcrumb">
              <GlassBar>
                <BackToLibrary className="h-control glass:h-10" />
              </GlassBar>
            </nav>
            <HeaderActions account={account} runStatus={facts.runStatus} hasLocalFolder={facts.hasLocalFolder} removed={facts.removed} updates={!facts.websites && !facts.ownFiles && !facts.needsAccount} size={{ files: files.items.length, bytes }} />
          </div>
          <div>
            <h1 className="m-0 min-w-0 text-display break-all">{account}</h1>
            <p className="m-0 mt-0.5 flex flex-wrap gap-x-3 text-ink-2 tabular-nums">
              <span>
                {formatCount(files.items.length)} {files.items.length === 1 ? "file" : "files"}, {formatBytes(bytes)}
              </span>
              {facts.websites ? <span>Single files from different websites</span> : facts.ownFiles ? <span>Your own files</span> : facts.site ? <span>{facts.account === undefined ? siteDef(facts.site).label : accountName({ site: facts.site, account: facts.account })}</span> : null}
              {facts.waiting ? <span>{newFilesLabel(facts.waiting)}</span> : updated && !facts.ownFiles ? <span>Updated {updated}</span> : null}
              {canSetAccount ? (
                <button type="button" onClick={() => setSettingAccount(true)} className="rounded-sm text-link hover:underline">
                  Set account…
                </button>
              ) : null}
            </p>
          </div>
          {facts.needsAccount && canSetAccount && askAccount && mixedKey === null ? (
            <Notice
              tone="warning"
              title="Which account is this?"
              onClose={() => setAskAccount(false)}
              action={
                <Button size="sm" variant="primary" onClick={() => setSettingAccount(true)}>
                  Set account…
                </Button>
              }
            >
              grabberX can&apos;t tell whose posts these are. This folder gets no updates until you set its account.
            </Notice>
          ) : null}
          {accountSet ? (
            <Notice tone={accountSet.tone} onClose={() => setAccountSet(null)}>
              {accountSet.text}
            </Notice>
          ) : null}
          {showMixedWarning ? (
            <Notice
              tone="warning"
              title={`This folder mixes ${mixedSiteNames(facts.mixedSites!)}`}
              onClose={() => setDismissedKey(mixedKey)}
              action={
                <Button size="sm" variant="primary" onClick={() => setSplitting(true)}>
                  Split folder…
                </Button>
              }
            >
              {facts.site
                ? `Update currently checks ${siteDef(facts.site).label} only. Split this folder so each site has its own folder and updates separately.`
                : "Update can only track one site per folder. Split this folder so each site updates separately."}
            </Notice>
          ) : null}
          {splitNotice ? (
            <Notice tone="info" onClose={() => setSplitNotice(null)}>
              {splitNotice}
            </Notice>
          ) : null}
        </div>
        <Gallery
          account={account}
          site={facts.site}
          items={files.items}
          meta={files.meta}
          marks={facts.marks}
          initialFile={initialFile}
          maxZipFiles={maxZipFiles}
          maxZipBytes={maxZipBytes}
          grouped={facts.grouped}
          removed={facts.removed}
          websites={facts.websites}
        />
      </AlbumEnter>
      <SetAccountDialog folder={settingAccount ? account : null} onClose={() => setSettingAccount(false)} onMessage={setAccountSet} />
      <SplitFolderDialog
        folder={splitting ? account : null}
        onClose={() => setSplitting(false)}
        onSplit={(result) => {
          setSplitNotice(splitSummaryMessage(result));
          router.refresh();
        }}
      />
    </>
  );
}
