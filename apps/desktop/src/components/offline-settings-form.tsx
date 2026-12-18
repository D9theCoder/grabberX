"use client";

import { useState } from "react";
import { offlineStatusAction, saveOfflineCacheDirAction, saveOfflineSettingsAction } from "@/app/settings/mobile-actions";
import type { OfflineSettingsSaveResult } from "@/app/settings/mobile-actions";
import { DraftRow, SwitchRow, toggleName, useAction, useLiveStatus, useSavedFlash } from "@/components/setting-fields";
import { CheckList } from "@/components/ui/check-list";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { SavedMark } from "@/components/ui/saved-mark";
import { Segmented } from "@/components/ui/segmented";
import { StackedText } from "@/components/ui/stacked-text";
import { formatBytes } from "@grabberx/shared/lib/format";
import { OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import { describeOfflineStatus } from "@grabberx/shared/lib/offline-status";
import type { OfflineEngineStatus, OfflineQuality, OfflineSettings, OfflineSettingsPatch } from "@grabberx/shared/lib/offline";

const STATUS_POLL_MS = 4000;

/** The "Offline on phone" group on the Settings page. */
export function OfflineSettingsForm({
  initial,
  statusPromise,
  availableAccounts,
}: {
  initial: OfflineSettings;
  /** Not awaited by the page: counting the library and testing the encoder take seconds. */
  statusPromise: Promise<OfflineEngineStatus | null>;
  availableAccounts: string[];
}) {
  const [settings, setSettings] = useState(initial);
  const [status, setStatus] = useLiveStatus(statusPromise, offlineStatusAction, () => settings.enabled, STATUS_POLL_MS);
  const [saved, setSaved] = useSavedFlash();
  const { busy, error, run } = useAction();

  function apply(data: OfflineSettingsSaveResult) {
    setSettings(data.settings);
    setStatus(data.status);
    setSaved(true);
  }

  const save = (patch: OfflineSettingsPatch) => run(() => saveOfflineSettingsAction(patch), apply);

  const accountMode = settings.accounts === "all" ? "all" : "selected";
  const selected = settings.accounts === "all" ? availableAccounts : settings.accounts;
  const selectedSet = new Set(settings.accounts === "all" ? [] : settings.accounts.map((name) => name.toLowerCase()));
  const preset =
    settings.selection === "all" ? "all" : [50, 500].includes(settings.newestCount) ? String(settings.newestCount) : "200";

  function changeSelectionPreset(value: string) {
    if (value === "all") return save({ selection: "all" });
    const count = Number(value);
    save({ selection: "newest", newestCount: Number.isFinite(count) && count > 0 ? count : 200 });
  }

  /** A number field saved when it holds a whole number that differs. */
  const numberRow = (key: "newestCount" | "phoneBudgetMB" | "pcCacheMB", props: { label: string; hint: string; min: number; max: number }) => (
    <DraftRow
      {...props}
      type="number"
      value={String(settings[key])}
      onCommit={(text) => {
        const value = Number(text);
        if (!Number.isInteger(value) || value === settings[key]) return;
        save(key === "newestCount" ? { selection: "newest", newestCount: value } : { [key]: value });
      }}
    />
  );

  const toggle = (key: "pauseImages" | "pauseVideos" | "includeImages" | "includeVideos" | "onlyWhenPluggedIn" | "gpuAllVideos", label: string, hint?: string) => (
    <SwitchRow label={label} hint={hint} checked={settings[key]} disabled={busy} onChange={(on) => save({ [key]: on })} />
  );

  const summary = status ? describeOfflineStatus(status) : { headline: "Checking what is ready…", detail: null };
  const converterMissing = settings.enabled && settings.includeVideos && status?.encoder.ffmpegAvailable === false;
  const working = status?.working[0];

  return (
    <section className="flex flex-col gap-5" aria-labelledby="offline-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="offline-title" className="m-0 px-3.5 text-title glass:px-4.5">
          Offline on phone
        </h2>
        <SavedMark on={saved === true} />
      </div>

      <Group>
        <SwitchRow
          label="Allow offline sync on paired phones"
          info="Saved files are visible to anyone who can unlock the phone."
          checked={settings.enabled}
          disabled={busy}
          onChange={(enabled) => save({ enabled })}
          hint="This PC prepares smaller copies, newest first, and a paired phone collects them by itself."
        />
        {settings.enabled ? (
          <>
            {/* Four lines are kept from the start: the status arrives late, and its lines come and go with every poll. */}
            <div
              data-group-text
              className="flex min-h-24 flex-col gap-0.5 px-3.5 py-3 text-small text-ink-2 max-sm:min-h-28"
              aria-live="polite"
            >
              <span className="text-ink tabular-nums">{summary.headline}</span>
              {summary.detail ? <span>{summary.detail}</span> : null}
              {working ? (
                <span className="truncate tabular-nums">
                  {working.kind === "video" ? "Converting" : "Preparing"} {working.name}
                  {working.percent !== null ? `, ${Math.round(working.percent * 100)}%` : ""}
                </span>
              ) : null}
              {status ? (
                <span className="mt-auto">
                  {status.encoder.ffmpegAvailable ? `Video converter: ${status.encoder.label}` : status.encoder.label}
                </span>
              ) : null}
            </div>
            {toggle("pauseImages", "Pause picture preparing", "Stops making picture copies until you turn this off. Copies already made still sync.")}
            {toggle("pauseVideos", "Pause video converting", "Stops the video converter until you turn this off. Copies already made still sync.")}
          </>
        ) : null}
      </Group>

      {converterMissing ? (
        <Notice tone="warning" title="Videos can't be prepared">
          The video converter that ships with grabberX was not found. Reinstall grabberX to restore it. Pictures still sync.
        </Notice>
      ) : null}

      <Group title="What to save">
        <Row
          label="Quality"
          hint={
            <StackedText
              current={settings.quality}
              options={OFFLINE_QUALITIES.map((quality) => ({
                value: quality,
                text: `${OFFLINE_QUALITY_SPECS[quality].blurb} Files that are already small are kept as they are.`,
              }))}
            />
          }
        >
          <Segmented
            label="Offline copy quality"
            size="sm"
            value={settings.quality}
            onChange={(value) => save({ quality: value as OfflineQuality })}
            options={OFFLINE_QUALITIES.map((quality) => ({ value: quality, label: OFFLINE_QUALITY_SPECS[quality].label }))}
          />
        </Row>
        <Row label="Accounts to include">
          <Segmented
            label="Accounts to include"
            size="sm"
            value={accountMode}
            onChange={(mode) => save({ accounts: mode === "all" ? "all" : selected })}
            options={[
              { value: "all", label: "All accounts" },
              { value: "selected", label: "Selected" },
            ]}
          />
        </Row>
        {accountMode === "selected" ? (
          <CheckList
            items={availableAccounts}
            checked={(folder) => selectedSet.has(folder.toLowerCase())}
            onToggle={(folder, on) => save({ accounts: toggleName(selected, folder, on) })}
            disabled={busy}
            empty="No accounts in the library yet."
          />
        ) : null}
        <Row label="Files per account" hint="The newest posts of each account.">
          <Segmented
            label="Files per account"
            size="sm"
            value={preset}
            onChange={changeSelectionPreset}
            options={[
              { value: "all", label: "All" },
              { value: "50", label: "50" },
              { value: "200", label: "200" },
              { value: "500", label: "500" },
            ]}
          />
        </Row>
        {settings.selection === "newest"
          ? numberRow("newestCount", { label: "Newest files per account", hint: "Any count from 1 to 10,000.", min: 1, max: 10000 })
          : null}
        {toggle("includeImages", "Include images")}
        {toggle("includeVideos", "Include videos")}
      </Group>

      <Group title="Limits">
        {numberRow("phoneBudgetMB", {
          label: "Phone storage limit (MB)",
          hint: "500 to 50,000. The phone keeps the newest files that fit.",
          min: 500,
          max: 50000,
        })}
        {numberRow("pcCacheMB", {
          label: "PC cache limit (MB)",
          hint: status ? `Prepared copies take ${formatBytes(status.cacheBytes)} now.` : "Files kept as they are take nothing.",
          min: 256,
          max: 100000,
        })}
        <DraftRow
          wide
          label="Cache folder"
          value={settings.cacheDir}
          placeholder="Default"
          disabled={busy}
          hint="Changing it moves the copies already made."
          onCommit={(dir) => {
            if (dir.trim() !== settings.cacheDir) run(() => saveOfflineCacheDirAction(dir), apply);
          }}
        />
        {toggle("onlyWhenPluggedIn", "Only prepare while plugged in", "Pauses on battery. Desktop PCs always count as plugged in.")}
        {toggle("gpuAllVideos", "Use the graphics card for all videos", "Off, only videos over 4 minutes use it. On is easier on the processor, but copies may be larger.")}
      </Group>

      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}
