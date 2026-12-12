"use client";

import { useEffect, useState, useTransition } from "react";
import { offlineStatusAction, saveOfflineCacheDirAction, saveOfflineSettingsAction } from "@/app/settings/mobile-actions";
import { CheckIcon } from "@/components/icons";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { StackedText } from "@/components/ui/stacked-text";
import { Switch } from "@/components/ui/switch";
import { formatBytes } from "@/lib/format";
import { OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@/lib/offline";
import { describeOfflineStatus } from "@/lib/offline-status";
import type { OfflineEngineStatus, OfflineQuality, OfflineSettings, OfflineSettingsPatch } from "@/lib/offline";

const STATUS_POLL_MS = 4000;
const SWITCH_ROW = "min-h-11.5 px-3.5 py-2";

function Saved() {
  return (
    <span className="inline-flex items-center gap-1 text-ink-2">
      <CheckIcon className="size-3" strokeWidth={2.25} />
      Saved
    </span>
  );
}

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
  const [settings, setSettings] = useState<OfflineSettings>(initial);
  const [status, setStatus] = useState<OfflineEngineStatus | null>(null);
  const [draft, setDraft] = useState({
    newestCount: String(initial.newestCount),
    phoneBudgetMB: String(initial.phoneBudgetMB),
    pcCacheMB: String(initial.pcCacheMB),
    cacheDir: initial.cacheDir,
  });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();

  useEffect(() => {
    let cancelled = false;
    // A promise from the server component is a thenable without .catch(), so wrap it before chaining.
    void Promise.resolve(statusPromise).then((next) => {
      if (!cancelled && next) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, [statusPromise]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 1500);
    return () => clearTimeout(timer);
  }, [saved]);

  useEffect(() => {
    if (!settings.enabled) return;
    let cancelled = false;
    const poll = async () => {
      if (document.visibilityState === "hidden") return;
      const next = await offlineStatusAction().catch(() => null);
      if (!cancelled && next) setStatus(next);
    };
    const timer = setInterval(() => void poll(), STATUS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [settings.enabled]);

  const accountMode = settings.accounts === "all" ? "all" : "selected";
  const selectedSet = new Set(settings.accounts === "all" ? [] : settings.accounts.map((name) => name.toLowerCase()));

  const selectionPreset =
    settings.selection === "all"
      ? "all"
      : settings.newestCount === 50 || settings.newestCount === 200 || settings.newestCount === 500
        ? String(settings.newestCount)
        : "custom";

  function save(patch: OfflineSettingsPatch) {
    setError(null);
    startBusy(async () => {
      const result = await saveOfflineSettingsAction(patch);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const next = result.data.settings;
      setSettings(next);
      setStatus(result.data.status);
      setDraft({
        newestCount: String(next.newestCount),
        phoneBudgetMB: String(next.phoneBudgetMB),
        pcCacheMB: String(next.pcCacheMB),
        cacheDir: next.cacheDir,
      });
      setSaved(true);
    });
  }

  function saveCacheDir(value: string) {
    setError(null);
    startBusy(async () => {
      const result = await saveOfflineCacheDirAction(value);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSettings(result.data.settings);
      setStatus(result.data.status);
      setDraft((previous) => ({ ...previous, cacheDir: result.data.settings.cacheDir }));
      setSaved(true);
    });
  }

  function changeAccountMode(mode: string) {
    if (mode === "all") {
      save({ accounts: "all" });
    } else {
      save({ accounts: settings.accounts === "all" ? availableAccounts : settings.accounts });
    }
  }

  function toggleAccount(folder: string, checked: boolean) {
    const current = settings.accounts === "all" ? [...availableAccounts] : [...settings.accounts];
    const key = folder.toLowerCase();
    const next = checked
      ? current.some((name) => name.toLowerCase() === key)
        ? current
        : [...current, folder]
      : current.filter((name) => name.toLowerCase() !== key);
    save({ accounts: next });
  }

  function changeSelectionPreset(value: string) {
    if (value === "all") {
      save({ selection: "all" });
    } else {
      const count = Number(value);
      save({ selection: "newest", newestCount: Number.isFinite(count) && count > 0 ? count : 200 });
    }
  }

  const summary = status ? describeOfflineStatus(status) : { headline: "Checking what is ready…", detail: null };
  const converterMissing = settings.enabled && settings.includeVideos && status?.encoder.ffmpegAvailable === false;
  const working = status?.working[0];

  return (
    <section className="flex flex-col gap-5" aria-labelledby="offline-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="offline-title" className="m-0 px-3.5 text-title">
          Offline on phone
        </h2>
        {saved ? (
          <span className="text-small">
            <Saved />
          </span>
        ) : null}
      </div>

      <Group foot="Saved files are visible to anyone who can unlock the phone.">
        <Switch
          className={SWITCH_ROW}
          label="Allow offline sync on paired phones"
          checked={settings.enabled}
          disabled={busy}
          onChange={(enabled) => save({ enabled })}
          hint="This PC prepares smaller copies, newest first, and a paired phone collects them by itself."
        />
        {settings.enabled ? (
          // Four lines are kept from the start: the status arrives late, and its lines come and go with every poll.
          <div
            className="flex min-h-22.5 flex-col gap-0.5 px-3.5 py-2.5 text-small text-ink-2 max-sm:min-h-26.5"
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
        ) : null}
        {settings.enabled ? (
          <Switch
            className={SWITCH_ROW}
            label="Pause picture preparing"
            checked={settings.pauseImages}
            disabled={busy}
            onChange={(pauseImages) => save({ pauseImages })}
            hint="Stops making picture copies until you turn this off. Copies already made still sync."
          />
        ) : null}
        {settings.enabled ? (
          <Switch
            className={SWITCH_ROW}
            label="Pause video converting"
            checked={settings.pauseVideos}
            disabled={busy}
            onChange={(pauseVideos) => save({ pauseVideos })}
            hint="Stops the video converter until you turn this off. Copies already made still sync."
          />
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
            onChange={changeAccountMode}
            options={[
              { value: "all", label: "All accounts" },
              { value: "selected", label: "Selected" },
            ]}
          />
        </Row>
        {accountMode === "selected" ? (
          <div className="px-3.5 py-2">
            {availableAccounts.length === 0 ? (
              <span className="text-small text-ink-2">No accounts in the library yet.</span>
            ) : (
              <ul className="m-0 flex max-h-52 list-none flex-col divide-y divide-line overflow-y-auto rounded-md bg-surface p-0">
                {availableAccounts.map((folder) => (
                  <li key={folder}>
                    <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3 px-3 py-1.5">
                      <span className="min-w-0 truncate">{folder}</span>
                      <input
                        type="checkbox"
                        checked={selectedSet.has(folder.toLowerCase())}
                        disabled={busy}
                        onChange={(event) => toggleAccount(folder, event.target.checked)}
                        className="size-3.5 accent-primary"
                      />
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        <Row label="Files per account" hint="The newest posts of each account.">
          <Segmented
            label="Files per account"
            size="sm"
            value={selectionPreset === "custom" ? "200" : selectionPreset}
            onChange={changeSelectionPreset}
            options={[
              { value: "all", label: "All" },
              { value: "50", label: "50" },
              { value: "200", label: "200" },
              { value: "500", label: "500" },
            ]}
          />
        </Row>
        {settings.selection === "newest" ? (
          <InputRow
            label="Newest files per account"
            type="number"
            min={1}
            max={10000}
            value={draft.newestCount}
            hint="Any count from 1 to 10,000."
            onChange={(event) => setDraft({ ...draft, newestCount: event.target.value })}
            onBlur={() => {
              const value = Number(draft.newestCount);
              if (Number.isInteger(value) && value !== settings.newestCount) {
                save({ selection: "newest", newestCount: value });
              }
            }}
          />
        ) : null}
        <Switch
          className={SWITCH_ROW}
          label="Include images"
          checked={settings.includeImages}
          disabled={busy}
          onChange={(includeImages) => save({ includeImages })}
        />
        <Switch
          className={SWITCH_ROW}
          label="Include videos"
          checked={settings.includeVideos}
          disabled={busy}
          onChange={(includeVideos) => save({ includeVideos })}
        />
      </Group>

      <Group title="Limits">
        <InputRow
          label="Phone storage limit (MB)"
          type="number"
          min={500}
          max={50000}
          value={draft.phoneBudgetMB}
          hint="500 to 50,000. The phone keeps the newest files that fit."
          onChange={(event) => setDraft({ ...draft, phoneBudgetMB: event.target.value })}
          onBlur={() => {
            const value = Number(draft.phoneBudgetMB);
            if (Number.isInteger(value) && value !== settings.phoneBudgetMB) save({ phoneBudgetMB: value });
          }}
        />
        <InputRow
          label="PC cache limit (MB)"
          type="number"
          min={256}
          max={100000}
          value={draft.pcCacheMB}
          hint={status ? `Prepared copies take ${formatBytes(status.cacheBytes)} now.` : "Files kept as they are take nothing."}
          onChange={(event) => setDraft({ ...draft, pcCacheMB: event.target.value })}
          onBlur={() => {
            const value = Number(draft.pcCacheMB);
            if (Number.isInteger(value) && value !== settings.pcCacheMB) save({ pcCacheMB: value });
          }}
        />
        <InputRow
          wide
          label="Cache folder"
          value={draft.cacheDir}
          placeholder="Default"
          disabled={busy}
          hint="Changing it moves the copies already made."
          onChange={(event) => setDraft({ ...draft, cacheDir: event.target.value })}
          onBlur={() => {
            if (draft.cacheDir.trim() !== settings.cacheDir) saveCacheDir(draft.cacheDir);
          }}
        />
        <Switch
          className={SWITCH_ROW}
          label="Only prepare while plugged in"
          checked={settings.onlyWhenPluggedIn}
          disabled={busy}
          onChange={(onlyWhenPluggedIn) => save({ onlyWhenPluggedIn })}
          hint="Pauses on battery. Desktop PCs always count as plugged in."
        />
        <Switch
          className={SWITCH_ROW}
          label="Use the graphics card for all videos"
          checked={settings.gpuAllVideos}
          disabled={busy}
          onChange={(gpuAllVideos) => save({ gpuAllVideos })}
          hint="Off, only videos over 4 minutes use it. On is easier on the processor, but copies may be larger."
        />
      </Group>

      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}
