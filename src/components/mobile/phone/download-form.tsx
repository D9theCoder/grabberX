"use client";

import { useId } from "react";
import { DisclosureRow } from "@/components/download/disclosure-row";
import { DownloadOptions } from "@/components/download/download-options";
import { SearchIcon } from "@/components/icons";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { DATE_OPTIONS } from "@/lib/form-helpers";
import type { DatePreset } from "@/lib/form-helpers";
import { formatBytes, formatCount, formatRelative, truncateMiddle } from "@/lib/format";
import { SITES, siteDef } from "@/lib/sites";
import type { AccountHint, Advanced, JobSpec, Media, SiteId } from "@/lib/spec";

interface PhoneDownloadFormProps {
  spec: JobSpec;
  accountInput: string;
  accountError?: string;
  hint: AccountHint | null;
  onSite: (site: SiteId) => void;
  onAccountInput: (raw: string) => void;
  onMedia: (media: Media) => void;
  datePreset: DatePreset;
  dateError?: string;
  onDatePreset: (preset: DatePreset) => void;
  onDates: (patch: { dateFrom?: string; dateTo?: string }) => void;
  onAdvanced: (patch: Partial<Advanced>) => void;
  cookiesDefault: Advanced["cookies"];
  folderOverride: string;
  folderError?: string;
  onFolderChange: (value: string) => void;
  caughtUp: boolean;
  caughtUpChanged: boolean;
  onCaughtUpChange: (value: boolean) => void;
  onCaughtUpReset: () => void;
  advancedChanged: number;
  /** Why this run cannot download in parallel; null when it can. */
  parallelBlock: string | null;
}

function hintOf(hint: AccountHint | null): { text?: string; error?: string; warn?: boolean } {
  switch (hint?.kind) {
    case "exists":
      return {
        text: `✓ On disk · ${formatCount(hint.files)} ${hint.files === 1 ? "file" : "files"} · ${formatBytes(hint.bytes)}${hint.lastRunAt ? ` · last run ${formatRelative(hint.lastRunAt)}` : ""}`,
      };
    case "new":
      return { text: `New account · will create ${truncateMiddle(hint.folder, 40)}/` };
    case "reserved":
      return { error: `"${hint.folder}" is used by the app itself. Choose a different folder name in Options → Folder name.` };
    case "active":
      return { text: "A run for this account is in progress.", warn: true };
    case "invalid":
      return { error: hint.message };
    default:
      return {};
  }
}

/** The PC's Download page for a phone: one large field for the account, then grouped rows. */
export function PhoneDownloadForm(props: PhoneDownloadFormProps) {
  const { spec } = props;
  const site = siteDef(spec.site);
  const isUrl = spec.site === "url";
  const found = hintOf(props.hint);
  const error = props.accountError ?? found.error;
  const message = error ?? found.text;
  const hintId = useId();

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div
          className={cn(
            "flex h-13 items-center gap-2.5 rounded-lg bg-sunken pr-2 pl-3.5 focus-within:shadow-[0_0_0_3px_var(--color-focus)]",
            error && "shadow-[0_0_0_2px_var(--color-danger)]",
          )}
        >
          <SearchIcon className="size-4.5 flex-none text-ink-2" />
          {site.prefix && props.accountInput ? (
            <span aria-hidden="true" className="-mr-2 text-ink-2">
              {site.prefix}
            </span>
          ) : null}
          <input
            aria-label={isUrl ? "Page URL" : "Account"}
            aria-invalid={error ? true : undefined}
            aria-describedby={message ? hintId : undefined}
            placeholder={isUrl ? "Link" : "Username or link"}
            value={props.accountInput}
            onChange={(event) => props.onAccountInput(event.target.value)}
            inputMode={isUrl ? "url" : undefined}
            enterKeyHint="go"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-2"
          />
          {site.beta ? <span className="flex-none text-small text-ink-2">beta</span> : null}
          <Select
            label="Site"
            value={spec.site}
            onChange={props.onSite}
            options={SITES.map((entry) => ({ value: entry.id, label: entry.label }))}
          />
        </div>
        {/* Always one line: the PC's answer arrives after typing stops, and must not push the form down. */}
        <p id={hintId} className={cn("m-0 min-h-4.5 px-3.5 text-small", error ? "text-danger" : found.warn ? "text-warn" : "text-ink-2")}>
          {message}
        </p>
      </div>

      <Group>
        <Row label="Media">
          <Segmented
            label="Media"
            value={spec.media}
            onChange={(value) => props.onMedia(value as Media)}
            options={[
              { value: "all", label: "All" },
              { value: "images", label: "Photos" },
              { value: "videos", label: "Videos" },
            ]}
          />
        </Row>
        <Row label="Posted" hint={props.dateError} hintTone="danger">
          <Select label="Posted" value={props.datePreset} onChange={props.onDatePreset} options={DATE_OPTIONS} />
        </Row>
        {props.datePreset === "custom" ? (
          <InputRow
            wide
            type="date"
            label="From"
            value={spec.dateFrom ?? ""}
            onChange={(event) => props.onDates({ dateFrom: event.target.value || undefined, dateTo: spec.dateTo })}
          />
        ) : null}
        {props.datePreset === "custom" ? (
          <InputRow
            wide
            type="date"
            label="To"
            value={spec.dateTo ?? ""}
            onChange={(event) => props.onDates({ dateFrom: spec.dateFrom, dateTo: event.target.value || undefined })}
          />
        ) : null}
        <DisclosureRow label="Options" summary={props.advancedChanged > 0 ? `${props.advancedChanged} changed` : "Defaults"}>
          <DownloadOptions
            advanced={spec.advanced}
            onChange={props.onAdvanced}
            cookiesDefault={props.cookiesDefault}
            supportsSize={site.supportsSize}
            isX={spec.site === "x"}
            parallelBlock={props.parallelBlock}
            folder={props.folderOverride}
            folderError={props.folderError}
            onFolderChange={props.onFolderChange}
            caughtUp={props.caughtUp}
            caughtUpChanged={props.caughtUpChanged}
            onCaughtUpChange={props.onCaughtUpChange}
            onCaughtUpReset={props.onCaughtUpReset}
          />
        </DisclosureRow>
      </Group>
    </>
  );
}
