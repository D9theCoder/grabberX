"use client";

import { useEffect, useState, useTransition } from "react";
import { offlineStatusAction, saveOfflineCacheDirAction, saveOfflineSettingsAction } from "@/app/settings/mobile-actions";
import { CheckIcon } from "@/components/icons";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { TextField } from "@/components/ui/text-field";
import { formatBytes } from "@/lib/format";
import { OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@/lib/offline";
import { describeOfflineStatus } from "@/lib/offline-status";
import type { OfflineEngineStatus, OfflineQuality, OfflineSettings, OfflineSettingsPatch } from "@/lib/offline";

const STATUS_POLL_MS = 4000;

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
  const spec = OFFLINE_QUALITY_SPECS[settings.quality];

  return (
    <section className="flex flex-col gap-6 border-t border-line pt-8" aria-labelledby="offline-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="offline-title" className="m-0 text-title">
          Offline on phone
        </h2>
        {saved ? (
          <span className="text-small">
            <Saved />
          </span>
        ) : null}
      </div>

      <Switch
        label="Allow offline sync on paired phones"
        checked={settings.enabled}
        disabled={busy}
        onChange={(enabled) => save({ enabled })}
        hint="This PC prepares a high-quality, smaller copy of your library in the background, newest first. A paired phone downloads the copies by itself whenever it is online, so it keeps working while this PC is off. Saved files are visible to anyone who can unlock the phone."
      />

      {settings.enabled ? (
        <div className="flex flex-col gap-1 rounded-md border border-line bg-sunken px-3.5 py-2.5 text-small text-ink-2" aria-live="polite">
          <span className="tabular-nums text-ink">{summary.headline}</span>
          {summary.detail ? <span>{summary.detail}</span> : null}
          {working ? (
            <span className="truncate font-mono">
              {working.kind === "video" ? "Converting" : "Preparing"} {working.name}
              {working.percent !== null ? ` · ${Math.round(working.percent * 100)}%` : ""}
            </span>
          ) : null}
          {status ? (
            <span>
              {status.encoder.ffmpegAvailable ? `Video converter: ${status.encoder.label}` : status.encoder.label}
            </span>
          ) : null}
        </div>
      ) : null}

      {converterMissing ? (
        <Notice tone="warning" title="Videos can't be prepared">
          The video converter that ships with grabberX was not found. Reinstall grabberX to restore it. Pictures still sync.
        </Notice>
      ) : null}

      <div className="flex flex-col gap-4 border-t border-line pt-4">
        <h3 className="m-0 text-label font-semibold text-ink">Quality</h3>
        <Segmented
          label="Offline copy quality"
          size="sm"
          columns={3}
          value={settings.quality}
          onChange={(value) => save({ quality: value as OfflineQuality })}
          options={OFFLINE_QUALITIES.map((quality) => ({ value: quality, label: OFFLINE_QUALITY_SPECS[quality].label }))}
        />
        <span className="text-small text-ink-2">
          {spec.blurb} Pictures and videos that are already small are kept exactly as they are.
        </span>
      </div>

      <div className="flex flex-col gap-4 border-t border-line pt-4">
        <h3 className="m-0 text-label font-semibold text-ink">What to save</h3>

        <div className="flex flex-col gap-1.5">
          <span className="text-label">Accounts to include</span>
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
        </div>

        {accountMode === "selected" ? (
          <div className="flex flex-col gap-1.5">
            {availableAccounts.length === 0 ? (
              <span className="text-small text-ink-2">No accounts in the library yet.</span>
            ) : (
              <ul className="m-0 flex max-h-52 list-none flex-col divide-y divide-line overflow-y-auto rounded-md border border-line bg-surface p-0">
                {availableAccounts.map((folder) => {
                  const checked = selectedSet.has(folder.toLowerCase());
                  return (
                    <li key={folder}>
                      <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 px-3 py-2 font-mono text-label text-ink">
                        <span className="min-w-0 truncate">{folder}</span>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          onChange={(event) => toggleAccount(folder, event.target.checked)}
                          className="size-4 accent-ink"
                        />
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <span className="text-label">Files per account</span>
          <Segmented
            label="Files per account"
            size="sm"
            columns={4}
            value={selectionPreset === "custom" ? "200" : selectionPreset}
            onChange={changeSelectionPreset}
            options={[
              { value: "all", label: "All" },
              { value: "50", label: "50 newest" },
              { value: "200", label: "200 newest" },
              { value: "500", label: "500 newest" },
            ]}
          />
          <span className="text-small text-ink-2">
            Limit each account to its newest posts to keep phone storage predictable.
          </span>
        </div>

        {settings.selection === "newest" ? (
          <TextField
            label="Newest files per account"
            type="number"
            min={1}
            max={10000}
            value={draft.newestCount}
            hint="Enter any count from 1 to 10,000."
            onChange={(event) => setDraft({ ...draft, newestCount: event.target.value })}
            onBlur={() => {
              const value = Number(draft.newestCount);
              if (Number.isInteger(value) && value !== settings.newestCount) {
                save({ selection: "newest", newestCount: value });
              }
            }}
          />
        ) : null}

        <div className="flex flex-col divide-y divide-line border-y border-line">
          <Switch
            label="Include images"
            checked={settings.includeImages}
            disabled={busy}
            onChange={(includeImages) => save({ includeImages })}
          />
          <Switch
            label="Include videos"
            checked={settings.includeVideos}
            disabled={busy}
            onChange={(includeVideos) => save({ includeVideos })}
          />
        </div>
      </div>

      <div className="flex flex-col gap-4 border-t border-line pt-4">
        <h3 className="m-0 text-label font-semibold text-ink">Limits and behaviour</h3>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            label="Phone storage limit (MB)"
            type="number"
            min={500}
            max={50000}
            value={draft.phoneBudgetMB}
            hint="500–50,000 MB. The phone keeps the newest files that fit."
            onChange={(event) => setDraft({ ...draft, phoneBudgetMB: event.target.value })}
            onBlur={() => {
              const value = Number(draft.phoneBudgetMB);
              if (Number.isInteger(value) && value !== settings.phoneBudgetMB) save({ phoneBudgetMB: value });
            }}
          />
          <TextField
            label="PC cache limit (MB)"
            type="number"
            min={256}
            max={100000}
            value={draft.pcCacheMB}
            hint={`${status ? `Prepared copies take ${formatBytes(status.cacheBytes)} on this PC now. ` : ""}Files kept as they are take nothing.`}
            onChange={(event) => setDraft({ ...draft, pcCacheMB: event.target.value })}
            onBlur={() => {
              const value = Number(draft.pcCacheMB);
              if (Number.isInteger(value) && value !== settings.pcCacheMB) save({ pcCacheMB: value });
            }}
          />
        </div>

        <TextField
          label="Cache folder"
          value={draft.cacheDir}
          placeholder="Default (inside the grabberX data folder)"
          disabled={busy}
          hint="Where the prepared copies are kept, for example D:\grabberX-offline. Changing it moves the copies already made. Leave it empty for the default folder."
          onChange={(event) => setDraft({ ...draft, cacheDir: event.target.value })}
          onBlur={() => {
            if (draft.cacheDir.trim() !== settings.cacheDir) saveCacheDir(draft.cacheDir);
          }}
        />

        <div className="flex flex-col divide-y divide-line border-y border-line">
          <Switch
            label="Only prepare while plugged in"
            checked={settings.onlyWhenPluggedIn}
            disabled={busy}
            onChange={(onlyWhenPluggedIn) => save({ onlyWhenPluggedIn })}
            hint="Pauses preparing while a laptop is on battery. Desktop PCs always count as plugged in."
          />
        </div>
      </div>

      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}
