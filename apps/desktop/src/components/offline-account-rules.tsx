"use client";

import { useState } from "react";
import { DraftRow } from "@/components/setting-fields";
import { SizeLimit } from "@/components/size-limit";
import { Button } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { SearchField } from "@/components/ui/search-field";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { ACCOUNT_LIMIT } from "@grabberx/shared/lib/storage";
import { describeAccountRule, OFFLINE_ACCOUNT_MODE_LABELS, OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import type { OfflineAccountMode, OfflineAccountRule, OfflinePriority, OfflineSettings, OfflineSettingsPatch } from "@grabberx/shared/lib/offline";

/** How many accounts show before "Show all", so a large library doesn't draw hundreds of pickers at once. */
const FIRST_SHOWN = 30;
const SAME = "same";

const MODE_OPTIONS = (Object.entries(OFFLINE_ACCOUNT_MODE_LABELS) as [OfflineAccountMode, string][]).map(([value, label]) => ({ value, label }));

/**
 * Settings → Storage → Each account: one row per account, with what it does on the phones and, opened, the choices it
 * makes for itself. What an account leaves as "Same as above" follows the settings for every account.
 */
export function OfflineAccountRules({
  settings,
  accounts,
  busy,
  save,
  saveSize,
}: {
  settings: OfflineSettings;
  accounts: readonly string[];
  busy: boolean;
  save: (patch: OfflineSettingsPatch) => void;
  /** For the size control, which waits for the answer. */
  saveSize: (patch: OfflineSettingsPatch) => Promise<ActionResult<unknown>>;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const ruleOf = (folder: string): OfflineAccountRule | undefined => {
    const key = folder.toLowerCase();
    return Object.entries(settings.accountRules).find(([name]) => name.toLowerCase() === key)?.[1];
  };
  // Accounts with a rule of their own first, so what was changed is easy to find again.
  const ordered = [...accounts].sort((a, b) => Number(ruleOf(b) !== undefined) - Number(ruleOf(a) !== undefined));
  const needle = query.trim().toLowerCase();
  const matching = needle ? ordered.filter((folder) => folder.toLowerCase().includes(needle)) : ordered;
  const shown = all || needle ? matching : matching.slice(0, FIRST_SHOWN);

  function changed(folder: string, next: Partial<OfflineAccountRule>): OfflineSettingsPatch {
    const merged = { mode: "inherit" as const, ...ruleOf(folder), ...next };
    // A choice set back to "Same as above" is left out, and a rule that says nothing is removed.
    const rule = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)) as OfflineAccountRule;
    return { accountRule: { folder, rule: rule.mode === "inherit" && Object.keys(rule).length === 1 ? null : rule } };
  }
  const change = (folder: string, next: Partial<OfflineAccountRule>) => save(changed(folder, next));

  return (
    <Group
      title="Each account"
      info="An account can keep only thumbnails on the phones, stay off them, or have its own quality, files, limit and priority. What it leaves as Same as above follows the settings for every account."
    >
      {accounts.length > 8 ? (
        <div className="px-3.5 py-2 glass:px-4.5">
          <SearchField label="Find an account" value={query} onChange={setQuery} className="w-full" />
        </div>
      ) : null}
      {accounts.length === 0 ? (
        <div data-group-text className="px-3.5 py-3 text-small text-ink-2">
          No accounts in the library yet.
        </div>
      ) : null}
      {shown.map((folder) => {
        const rule = ruleOf(folder);
        const expanded = open === folder;
        return (
          <div key={folder} className="flex flex-col">
            <Row label={folder} hint={describeAccountRule(rule)}>
              <Select
                label={`What ${folder} does on phones`}
                value={rule?.mode ?? "inherit"}
                disabled={busy}
                options={MODE_OPTIONS}
                onChange={(mode) => change(folder, { mode })}
              />
              <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : folder)}>
                {expanded ? "Less" : "More"}
              </Button>
            </Row>
            {expanded ? <AccountDetails folder={folder} rule={rule} busy={busy} change={(next) => change(folder, next)} saveLimit={(mb) => saveSize(changed(folder, { budgetMB: mb ?? undefined }))} /> : null}
          </div>
        );
      })}
      {!all && !needle && matching.length > FIRST_SHOWN ? (
        <Row label={`${matching.length - FIRST_SHOWN} more accounts`}>
          <Button size="sm" onClick={() => setAll(true)}>
            Show all
          </Button>
        </Row>
      ) : null}
    </Group>
  );
}

function AccountDetails({
  folder,
  rule,
  busy,
  change,
  saveLimit,
}: {
  folder: string;
  rule: OfflineAccountRule | undefined;
  busy: boolean;
  change: (next: Partial<OfflineAccountRule>) => void;
  saveLimit: (mb: number | null) => Promise<ActionResult<unknown>>;
}) {
  const files = rule?.selection ?? SAME;
  return (
    <div className="flex flex-col pl-4">
      <Row label="Quality">
        <Select
          label={`Quality for ${folder}`}
          value={rule?.quality ?? SAME}
          disabled={busy}
          options={[{ value: SAME, label: "Same as above" }, ...OFFLINE_QUALITIES.map((value) => ({ value, label: OFFLINE_QUALITY_SPECS[value].label }))]}
          onChange={(value) => change({ quality: value === SAME ? undefined : (value as OfflineAccountRule["quality"]) })}
        />
      </Row>
      <Row label="Media">
        <Select
          label={`Media for ${folder}`}
          value={rule?.media ?? SAME}
          disabled={busy}
          options={[
            { value: SAME, label: "Same as above" },
            { value: "both", label: "Pictures and videos" },
            { value: "images", label: "Pictures only" },
            { value: "videos", label: "Videos only" },
          ]}
          onChange={(value) => change({ media: value === SAME ? undefined : (value as OfflineAccountRule["media"]) })}
        />
      </Row>
      <Row label="Files">
        <Select
          label={`Files for ${folder}`}
          value={files}
          disabled={busy}
          options={[
            { value: SAME, label: "Same as above" },
            { value: "all", label: "All" },
            { value: "newest", label: "The newest" },
            { value: "days", label: "The last few days" },
          ]}
          onChange={(value) => change({ selection: value === SAME ? undefined : (value as OfflineAccountRule["selection"]) })}
        />
      </Row>
      {files === "newest" ? (
        <DraftRow
          type="number"
          label="How many"
          hint="1 to 100,000. Empty follows the settings above."
          min={1}
          max={100000}
          value={rule?.newestCount ? String(rule.newestCount) : ""}
          onCommit={(text) => change({ newestCount: wholeOrUndefined(text) })}
        />
      ) : null}
      {files === "days" ? (
        <DraftRow
          type="number"
          label="Days"
          hint="1 to 3,650. Empty follows the settings above."
          min={1}
          max={3650}
          value={rule?.newestDays ? String(rule.newestDays) : ""}
          onCommit={(text) => change({ newestDays: wholeOrUndefined(text) })}
        />
      ) : null}
      <Row label="Its own limit" hint="The most room its copies take on a phone.">
        <SizeLimit
          title="Limit for this account on each phone"
          value={rule?.budgetMB ?? null}
          none="No limit"
          range={ACCOUNT_LIMIT}
          first="A phone over it removes this account's copies that come last in the order."
          onSave={saveLimit}
        />
      </Row>
      <Row label="Priority" hint="High gets room before other accounts when not everything fits.">
        <Segmented
          label={`Priority of ${folder}`}
          size="sm"
          value={rule?.priority ?? "normal"}
          onChange={(value) => change({ priority: value === "normal" ? undefined : (value as OfflinePriority) })}
          options={[
            { value: "high", label: "High" },
            { value: "normal", label: "Normal" },
            { value: "low", label: "Low" },
          ]}
        />
      </Row>
    </div>
  );
}

/** A whole number of 1 or more, or undefined for an empty or unusable field. */
function wholeOrUndefined(text: string): number | undefined {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= 1 ? value : undefined;
}
