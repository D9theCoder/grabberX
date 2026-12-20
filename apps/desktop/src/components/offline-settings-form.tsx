"use client";

import { useRef, useState } from "react";
import {
  importOfflineProfileAction,
  offlineStatusAction,
  retryOfflineCopiesAction,
  saveOfflineCacheDirAction,
  saveOfflineSettingsAction,
} from "@/app/settings/mobile-actions";
import type { OfflineSettingsSaveResult } from "@/app/settings/mobile-actions";
import { OfflineAccountRules } from "@/components/offline-account-rules";
import { DraftRow, SwitchRow, toggleName, useAction, useLiveStatus, useSavedFlash } from "@/components/setting-fields";
import { SizeLimit } from "@/components/size-limit";
import { Button, SwapLabel } from "@/components/ui/button";
import { CheckList } from "@/components/ui/check-list";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { StackedText } from "@/components/ui/stacked-text";
import { formatCount } from "@grabberx/shared/lib/format";
import { OFFLINE_PRESETS, OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS, offlineProfileText } from "@grabberx/shared/lib/offline";
import { FILE_SIZE_LIMIT, PHONE_COPIES_LIMIT } from "@grabberx/shared/lib/storage";
import { describeOfflineStatus } from "@grabberx/shared/lib/offline-status";
import type {
  OfflineEngineStatus,
  OfflineFavorites,
  OfflineOrder,
  OfflineQuality,
  OfflineSettings,
  OfflineSettingsPatch,
} from "@grabberx/shared/lib/offline";

const STATUS_POLL_MS = 4000;

const FAVORITES_OPTIONS: { value: OfflineFavorites; label: string; text: string }[] = [
  { value: "normal", label: "Like any file", text: "Favorites take their turn with every other file." },
  { value: "first", label: "First", text: "Favorites get room before anything else, whatever their age." },
  { value: "only", label: "Only", text: "Only favorites get copies. Every file still has its thumbnail." },
];

const ORDER_OPTIONS: { value: OfflineOrder; label: string; text: string }[] = [
  { value: "newest", label: "Newest", text: "When not everything fits, the newest posts are kept." },
  { value: "oldest", label: "Oldest", text: "When not everything fits, the oldest posts are kept." },
  { value: "smallest", label: "Smallest", text: "When not everything fits, the smallest files are kept, so the most files fit." },
];

const WORKER_OPTIONS = [
  { value: "0", label: "Automatic" },
  ...[1, 2, 3, 4, 6, 8].map((count) => ({ value: String(count), label: String(count) })),
];

/** What a row of up next says about a file. */
const KIND_WORD = { image: "Picture", video: "Video" } as const;

/** Settings → Storage, the part about the copies phones keep: the common choices, and the rest behind Show. */
export function OfflineSettingsForm({
  initial,
  statusPromise,
  availableAccounts,
  storageChanged,
}: {
  initial: OfflineSettings;
  /** Not awaited by the page: counting the library and testing the encoder take seconds. */
  statusPromise: Promise<OfflineEngineStatus | null>;
  availableAccounts: string[];
  /** The copies moved to another disk. */
  storageChanged: () => void;
}) {
  const [settings, setSettings] = useState(initial);
  const [status, setStatus] = useLiveStatus(statusPromise, offlineStatusAction, () => settings.enabled, STATUS_POLL_MS);
  const [saved, setSaved] = useSavedFlash();
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  const [choosing, setChoosing] = useState(false);
  const [more, setMore] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  function apply(data: OfflineSettingsSaveResult) {
    setSettings(data.settings);
    setStatus(data.status);
    setSaved(true);
  }

  const save = (patch: OfflineSettingsPatch) => {
    setNote(null);
    run(() => saveOfflineSettingsAction(patch), apply);
  };

  async function saveSize(patch: OfflineSettingsPatch) {
    const result = await saveOfflineSettingsAction(patch);
    if (result.ok) apply(result.data);
    return result;
  }

  const accountMode = settings.accounts === "all" ? "all" : "selected";
  const selected = settings.accounts === "all" ? availableAccounts : settings.accounts;
  const selectedSet = new Set(settings.accounts === "all" ? [] : settings.accounts.map((name) => name.toLowerCase()));
  const preset =
    settings.selection === "all"
      ? "all"
      : settings.selection === "days"
        ? "days"
        : [50, 500].includes(settings.newestCount)
          ? String(settings.newestCount)
          : "200";

  function changeSelectionPreset(value: string) {
    if (value === "all") return save({ selection: "all" });
    if (value === "days") return save({ selection: "days" });
    const count = Number(value);
    save({ selection: "newest", newestCount: Number.isFinite(count) && count > 0 ? count : 200 });
  }

  type NumberKey = "newestCount" | "newestDays" | "maxVideoMinutes";
  /** A number field saved when it holds a whole number that differs. */
  const numberRow = (key: NumberKey, props: { label: string; hint: string; min: number; max: number }) => (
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

  type SwitchKey = "pauseImages" | "pauseVideos" | "includeImages" | "includeVideos" | "onlyWhenPluggedIn" | "gpuAllVideos" | "waitForDownloads";
  const toggle = (key: SwitchKey, label: string, hint?: string) => (
    <SwitchRow label={label} hint={hint} checked={settings[key]} disabled={busy} onChange={(on) => save({ [key]: on })} />
  );

  function exportProfile() {
    const url = URL.createObjectURL(new Blob([offlineProfileText(settings)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "grabberX offline profile.json";
    link.click();
    // The download has started by the time this runs.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importProfile(file: File) {
    const text = await file.text().catch(() => "");
    setNote(null);
    run(
      () => importOfflineProfileAction(text),
      (data) => {
        apply(data);
        setNote(
          data.ignored > 0
            ? `Profile applied. ${formatCount(data.ignored)} of its settings weren't valid here and were left as they were.`
            : "Profile applied.",
        );
      },
    );
  }

  const summary = status ? describeOfflineStatus(status) : { headline: "Checking what is ready…", detail: null };
  const converterMissing =
    settings.enabled && settings.includeVideos && settings.quality !== "original" && status?.encoder.ffmpegAvailable === false;
  const working = status?.working[0];
  const failed = status?.totals.failed ?? 0;
  const skipped = status?.skipped;
  const leftOut = skipped
    ? [
        skipped.favorites > 0 ? `${formatCount(skipped.favorites)} not favorites` : null,
        skipped.size > 0 ? `${formatCount(skipped.size)} too large` : null,
        skipped.length > 0 ? `${formatCount(skipped.length)} too long` : null,
        skipped.account > 0 ? `${formatCount(skipped.account)} in thumbnail-only accounts` : null,
        skipped.budget > 0 ? `${formatCount(skipped.budget)} past the storage limit` : null,
      ].filter((part) => part !== null)
    : [];
  const upNext = status?.upNext ?? [];

  return (
    <div className="flex flex-col gap-5">
      <Group title="Offline copies on phones" info="Saved files are visible to anyone who can unlock the phone.">
        <SwitchRow
          label="Make offline copies for phones"
          checked={settings.enabled}
          disabled={busy}
          saved={saved === true}
          onChange={(enabled) => save({ enabled })}
          hint="This PC makes copies, and phones collect them by themselves. Off, phones still browse the library."
        />
        {settings.enabled ? (
          <>
            {/* Five lines are kept from the start: the status arrives late, and its lines come and go with every poll. */}
            <div
              data-group-text
              className="flex min-h-28 flex-col gap-0.5 px-3.5 py-3 text-small text-ink-2 max-sm:min-h-32"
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
              {leftOut.length > 0 ? <span className="tabular-nums">Left out: {leftOut.join(", ")}.</span> : null}
              {status ? (
                <span className="mt-auto">
                  {status.encoder.ffmpegAvailable ? `Video converter: ${status.encoder.label}` : status.encoder.label}
                </span>
              ) : null}
            </div>
          </>
        ) : null}
        <Row label="Limit on each phone" hint="Every phone uses this limit. The PC makes no more copies than its own limit above, either.">
          <SizeLimit
            title="Limit on each phone"
            value={settings.phoneBudgetMB}
            range={PHONE_COPIES_LIMIT}
            first="Every phone uses this limit. A phone over it removes the copies that come last in the order under What phones save."
            onSave={(mb) => saveSize({ phoneBudgetMB: mb! })}
          />
        </Row>
        <Row
          label="Quality"
          hint={
            <StackedText
              current={settings.quality}
              options={OFFLINE_QUALITIES.map((quality) => ({
                value: quality,
                text: OFFLINE_QUALITY_SPECS[quality].keep
                  ? OFFLINE_QUALITY_SPECS[quality].blurb
                  : `${OFFLINE_QUALITY_SPECS[quality].blurb} Files that are already small are kept as they are.`,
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
        <Row label="What phones save" hint="Accounts, how many files, and what is kept first.">
          <Button size="sm" aria-label={`${choosing ? "Hide" : "Show"} what phones save`} aria-expanded={choosing} onClick={() => setChoosing((open) => !open)}>
            <SwapLabel others={["Show", "Hide"]}>{choosing ? "Hide" : "Show"}</SwapLabel>
          </Button>
        </Row>
        <Row label="More options" hint="Presets, each account, skipped files, speed and the folder.">
          <Button size="sm" aria-label={`${more ? "Hide" : "Show"} more options`} aria-expanded={more} onClick={() => setMore((open) => !open)}>
            <SwapLabel others={["Show", "Hide"]}>{more ? "Hide" : "Show"}</SwapLabel>
          </Button>
        </Row>
      </Group>

      {converterMissing ? (
        <Notice tone="warning" title="Videos can't be prepared">
          The video converter that ships with grabberX was not found. Reinstall grabberX to restore it. Pictures still sync.
        </Notice>
      ) : null}

      {choosing ? (
        <Group title="What phones save">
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
          <Row label="Files per account" hint="The newest posts of each account, or those of the last few days.">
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
                { value: "days", label: "Days" },
              ]}
            />
          </Row>
          {settings.selection === "newest"
            ? numberRow("newestCount", { label: "Newest files per account", hint: "Any count from 1 to 100,000.", min: 1, max: 100000 })
            : null}
          {settings.selection === "days"
            ? numberRow("newestDays", { label: "Posted in the last (days)", hint: "1 to 3,650, by when the post was made.", min: 1, max: 3650 })
            : null}
          {toggle("includeImages", "Include images")}
          {toggle("includeVideos", "Include videos")}
          <Row label="Favorites" hint={<StackedText current={settings.favorites} options={FAVORITES_OPTIONS} />}>
            <Segmented
              label="Favorites"
              size="sm"
              value={settings.favorites}
              onChange={(value) => save({ favorites: value as OfflineFavorites })}
              options={FAVORITES_OPTIONS}
            />
          </Row>
          <Row label="Keep first" hint={<StackedText current={settings.order} options={ORDER_OPTIONS} />}>
            <Segmented label="Keep first" size="sm" value={settings.order} onChange={(value) => save({ order: value as OfflineOrder })} options={ORDER_OPTIONS} />
          </Row>
        </Group>
      ) : null}

      {more ? (
        <>
          <Group title="Presets" info="A preset sets several of the choices below at once. Accounts' own choices and the storage limits stay as they are.">
            <Row label="Start from a preset">
              <Select
                label="Start from a preset"
                value="none"
                disabled={busy}
                options={[{ value: "none", label: "Choose…" }, ...OFFLINE_PRESETS.map((item) => ({ value: item.id, label: item.label }))]}
                onChange={(id) => {
                  const chosen = OFFLINE_PRESETS.find((item) => item.id === id);
                  if (chosen) save(chosen.patch);
                }}
              />
            </Row>
            <Row label="Profile" hint="Keep these choices in a file, or use one from another PC.">
              <Button size="sm" onClick={exportProfile}>
                Export
              </Button>
              <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
                Import
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                aria-label="Offline profile file"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importProfile(file);
                }}
              />
            </Row>
          </Group>

          <Group title="Skipped files">
            <Row label="Skip large files" hint="Measured on the original file.">
              <SizeLimit
                title="Skip files larger than"
                value={settings.maxFileMB === 0 ? null : settings.maxFileMB}
                none="No limit"
                range={FILE_SIZE_LIMIT}
                first="Phones remove the copies they hold of larger files."
                onSave={(mb) => saveSize({ maxFileMB: mb ?? 0 })}
              />
            </Row>
            {numberRow("maxVideoMinutes", { label: "Skip videos over (minutes)", hint: "0 for no limit.", min: 0, max: 10000 })}
          </Group>

          <OfflineAccountRules settings={settings} accounts={availableAccounts} busy={busy} save={save} saveSize={saveSize} />

          <Group title="Making the copies">
            {settings.enabled ? (
              <>
                <Row label="Up next" info="The files the PC makes copies of next, in order.">
                  <span className="max-w-80 truncate text-small text-ink-2 tabular-nums">
                    {upNext.length === 0
                      ? "Nothing waiting"
                      : `${upNext
                          .slice(0, 3)
                          .map((item) => `${KIND_WORD[item.kind]} from ${item.account}`)
                          .join(", ")}${upNext.length > 3 ? `, ${formatCount(upNext.length - 3)} more` : ""}`}
                  </span>
                </Row>
                <Row label="Copies that couldn't be made" hint={failed > 0 ? `${formatCount(failed)}. The PC gave up after a few tries.` : "None."}>
                  <Button size="sm" disabled={busy || failed === 0} onClick={() => run(retryOfflineCopiesAction, apply)}>
                    Try again
                  </Button>
                </Row>
                {toggle("pauseImages", "Pause picture preparing", "Stops making picture copies until you turn this off. Copies already made still sync.")}
                {toggle("pauseVideos", "Pause video converting", "Stops the video converter until you turn this off. Copies already made still sync.")}
              </>
            ) : null}
            <Row label="Pictures at once" hint="Automatic uses 1 on a processor with 4 cores or fewer, 2 otherwise.">
              <Select
                label="Pictures at once"
                value={String(settings.imageWorkers)}
                disabled={busy}
                options={WORKER_OPTIONS}
                onChange={(value) => save({ imageWorkers: Number(value) })}
              />
            </Row>
            <Row label="Videos at once" hint="More is faster on a strong PC, and slows other work on it.">
              <Segmented
                label="Videos at once"
                size="sm"
                value={String(settings.videoWorkers)}
                onChange={(value) => save({ videoWorkers: Number(value) })}
                options={["1", "2", "3", "4"]}
              />
            </Row>
            {toggle("waitForDownloads", "Wait for downloads", "Videos are converted once a download has finished, so the two don't compete for the PC.")}
            {toggle("onlyWhenPluggedIn", "Only prepare while plugged in", "Pauses on battery. Desktop PCs always count as plugged in.")}
            {toggle("gpuAllVideos", "Use the graphics card for all videos", "Off, only videos over 4 minutes use it. On is easier on the processor, but copies may be larger.")}
            <DraftRow
              wide
              label="Folder for the copies"
              value={settings.cacheDir}
              placeholder="Default"
              disabled={busy}
              hint="Changing it moves the copies already made."
              onCommit={(dir) => {
                if (dir.trim() !== settings.cacheDir) run(() => saveOfflineCacheDirAction(dir), (data) => {
                    apply(data);
                    storageChanged();
                  });
              }}
            />
          </Group>
        </>
      ) : null}

      {note ? <Notice onClose={() => setNote(null)}>{note}</Notice> : null}
      {error ? (
        <Notice tone="danger" onClose={() => setError(null)}>
          {error}
        </Notice>
      ) : null}
    </div>
  );
}
