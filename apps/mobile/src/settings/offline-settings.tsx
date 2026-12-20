/**
 * The pages behind Settings → Storage → What to save: what this phone does by itself (the files it keeps, when it
 * saves), and the PC's choices for the copies it prepares, which a phone with "Can change settings" may change.
 */
import { router } from "expo-router";
import { useState } from "react";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import {
  OFFLINE_PRESETS,
  OFFLINE_QUALITIES,
  OFFLINE_QUALITY_SPECS,
} from "@grabberx/shared/lib/offline";
import type { OfflineFavorites, OfflineOrder, OfflineSettingsPatch, PhoneOfflineSettings } from "@grabberx/shared/lib/offline";
import { FILE_SIZE_LIMIT, sizeLabel } from "@grabberx/shared/lib/storage";
import type { KeepMedia, KeepPrefs } from "../core/keep";
import type { KeepSnapshot } from "../core/keep-engine";
import { keptOnPurpose } from "../core/storage";
import { useKeepSnapshot } from "../state/keep";
import { useLibrary } from "../state/library-context";
import { TextButton } from "../ui/controls";
import { CommitRow, Disclosure, Group, Row, Segmented, SelectRow, StackedRow, SwitchRow } from "../ui/group";
import { confirm } from "../ui/overlays";
import { SizeSheet } from "../ui/size-limit";
import type { SizeLimit } from "../ui/size-limit";

const AT_ONCE = ["1", "2", "4", "8"] as const;

const OPENED: { value: "off" | KeepMedia; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "images", label: "Photos" },
  { value: "videos", label: "Videos" },
  { value: "both", label: "All" },
];

const FAVORITES: { value: OfflineFavorites; label: string; hint: string }[] = [
  { value: "normal", label: "Like any file", hint: "Favorites take their turn with every other file." },
  { value: "first", label: "First", hint: "Favorites get room before anything else, whatever their age." },
  { value: "only", label: "Only", hint: "Only favorites get copies. Every file still has its thumbnail." },
];

const ORDERS: { value: OfflineOrder; label: string; hint: string }[] = [
  { value: "newest", label: "Newest", hint: "When not everything fits, the newest posts are kept." },
  { value: "oldest", label: "Oldest", hint: "When not everything fits, the oldest posts are kept." },
  { value: "smallest", label: "Smallest", hint: "When not everything fits, the smallest files are kept, so the most fit." },
];

function keptLine(state: KeepSnapshot): string {
  // Opened files are counted under Opened files in Storage, with the caches.
  const { held, bytes } = keptOnPurpose(state);
  const here = `${formatCount(held)} ${held === 1 ? "file" : "files"}, ${formatBytes(bytes)}`;
  if (state.waiting === "storage") return `${here}. This phone is out of storage.`;
  if (state.waiting === "charging") return `${here}. Waiting for a charger.`;
  if (state.waiting === "unmetered") return `${here}. Waiting for Wi-Fi.`;
  if (state.current) return `${here}. Saving ${state.current}.`;
  if (state.missing > 0 && state.outdated) return `${here}. Update grabberX on the PC to save smaller files.`;
  if (state.missing > 0 && state.unavailable === state.missing) return `${here}. ${formatCount(state.missing)} more once the PC or Google Drive can be reached.`;
  if (state.missing > 0) return `${here}. ${formatCount(state.missing)} still to save.`;
  return `${here}.`;
}

/** Settings → Storage → Kept files: what this phone keeps by itself. */
export function KeptSettings() {
  const { prefs, keep, setKeep } = useLibrary();
  const kept = useKeepSnapshot(keep);
  const choices = prefs.keep;
  const pinned = Object.keys(choices.pinned).length;
  const accounts = Object.keys(choices.accounts).length;
  const change = (next: Partial<KeepPrefs>) => setKeep((current) => ({ ...current, ...next }));

  return (
    <Group footer="Saved from the PC at home, or from Google Drive while you're away when this phone may view it. Smaller sizes come from the PC only. Clear them in Settings → Storage.">
      <Row label="Kept here" hint={keptLine(kept)} />
      <SwitchRow
        label="Keep favorites"
        hint="Every file of a favorite post, saved here as it is starred."
        value={choices.favorites}
        onChange={(favorites) => change({ favorites })}
      />
      <Row
        label="By account"
        hint={accounts > 0 ? `${formatCount(accounts)} kept` : "Every file of an account, or its newest."}
        onPress={() => router.push("/offline-accounts")}
      />
      <StackedRow
        label="Keep what I open"
        hint={`A file looked at in the viewer is saved here too. Past ${sizeLabel(choices.openedLimitMB)}, the oldest go first. Change that limit, or clear them, under Opened files in Storage.`}
      >
        <Segmented label="Keep what I open" value={choices.autoOpened} options={OPENED} onChange={(autoOpened) => change({ autoOpened })} stretch />
      </StackedRow>
      <Row label="Kept by hand" hint={pinned > 0 ? `${formatCount(pinned)} ${pinned === 1 ? "file" : "files"}` : "Hold a file and choose Keep here, or use the viewer's menu."}>
        <TextButton
          label="Let go"
          accessibilityLabel="Let go of the files kept by hand"
          disabled={pinned === 0}
          onPress={() =>
            confirm({
              title: `Let go of ${formatCount(pinned)} ${pinned === 1 ? "file" : "files"}?`,
              body: "They are removed from this phone unless another choice keeps them.",
              action: "Let go",
              onConfirm: () => change({ pinned: {} }),
            })
          }
        />
      </Row>
      <Disclosure label="More options">
        <StackedRow label="Kept files saved at once" hint="More is faster on a fast network.">
          <Segmented
            label="Kept files saved at once"
            value={String(choices.workers) as "1" | "2" | "3" | "4"}
            options={(["1", "2", "3", "4"] as const).map((value) => ({ value, label: value }))}
            onChange={(value) => change({ workers: Number(value) })}
            stretch
          />
        </StackedRow>
      </Disclosure>
    </Group>
  );
}

/** Settings → Storage → When to save: what saving on this phone waits for. */
export function WhenSettings() {
  const { prefs, setPauseOnBatterySaver, setSyncOptions, sync } = useLibrary();
  return (
    <Group footer="These hold offline copies, thumbnails and kept files alike.">
      <SwitchRow
        label="Only on Wi-Fi"
        hint="Saving waits for a network that isn't metered."
        value={prefs.onlyUnmetered}
        onChange={(onlyUnmetered) => setSyncOptions({ onlyUnmetered })}
      />
      <SwitchRow
        label="Only while charging"
        hint="Saving waits for a charger."
        value={prefs.onlyWhenCharging}
        onChange={(onlyWhenCharging) => setSyncOptions({ onlyWhenCharging })}
      />
      <SwitchRow
        label="Pause in Battery Saver"
        hint="Saving waits while Android's Battery Saver is on."
        value={prefs.pauseOnBatterySaver}
        onChange={setPauseOnBatterySaver}
      />
      <Disclosure label="More options">
        <StackedRow label="Copies saved at once" hint="Copies from the PC fetched side by side. More is faster on a fast network.">
          <Segmented
            label="Copies saved at once"
            value={String(prefs.syncWorkers) as (typeof AT_ONCE)[number]}
            options={AT_ONCE.map((value) => ({ value, label: value }))}
            onChange={(value) => setSyncOptions({ syncWorkers: Number(value) })}
            stretch
          />
        </StackedRow>
        <Row label="Copies the PC couldn't send" hint="Ask for them all again now, instead of waiting.">
          <TextButton label="Try again" disabled={!sync} onPress={() => sync?.retryFailed()} />
        </Row>
      </Disclosure>
    </Group>
  );
}

/** Settings → Storage → Copies made by the PC: the PC's choices for them, the common ones first. */
export function CopiesSettings({
  offline,
  locked,
  status,
  save,
  saveNumber,
  retry,
}: {
  offline: PhoneOfflineSettings;
  locked: boolean;
  status: { text: string; danger?: boolean } | null;
  save: (patch: OfflineSettingsPatch) => void;
  saveNumber: (raw: string, patch: (value: number) => OfflineSettingsPatch) => void;
  retry: () => void;
}) {
  // A PC from before account rules sends none of these, and takes none of them.
  const rules = offline.accountRules !== undefined;
  const selection = offline.selection ?? "all";
  const [limit, setLimit] = useState<SizeLimit | null>(null);
  const maxFileMB = offline.maxFileMB ?? 0;
  const plugged = (
    <SwitchRow
      label="Only prepare while plugged in"
      hint="Pauses preparing while a laptop is on battery. Desktop PCs always count as plugged in."
      value={offline.onlyWhenPluggedIn}
      disabled={locked}
      onChange={(onlyWhenPluggedIn) => save({ onlyWhenPluggedIn })}
    />
  );
  const graphics =
    offline.gpuAllVideos !== undefined ? (
      <SwitchRow
        label="Use the graphics card for all videos"
        hint="Off, only videos over 4 minutes use it. On is easier on the PC's processor, but copies may be larger."
        value={offline.gpuAllVideos}
        disabled={locked}
        onChange={(gpuAllVideos) => save({ gpuAllVideos })}
      />
    ) : null;
  return (
    <>
      <Group title="On every paired phone" status={status}>
        <SwitchRow
          label="Make offline copies for phones"
          hint="The PC prepares copies of your library, and paired phones collect them when online. Off stops only these copies."
          value={offline.enabled}
          disabled={locked}
          onChange={(enabled) => save({ enabled })}
        />
        {rules ? (
          <SelectRow
            label="Start from a preset"
            hint="Sets several choices at once. Accounts' own choices and the limits stay."
            value="none"
            options={[{ value: "none", label: "Choose" }, ...OFFLINE_PRESETS.map((item) => ({ value: item.id, label: item.label, hint: item.blurb }))]}
            disabled={locked}
            onChange={(id) => {
              const chosen = OFFLINE_PRESETS.find((item) => item.id === id);
              if (chosen) save(chosen.patch);
            }}
          />
        ) : null}
        <SelectRow
          label="Offline copy quality"
          hint={OFFLINE_QUALITY_SPECS[offline.quality].blurb}
          value={offline.quality}
          options={(rules ? OFFLINE_QUALITIES : OFFLINE_QUALITIES.filter((value) => value !== "original")).map((value) => ({
            value,
            label: OFFLINE_QUALITY_SPECS[value].label,
            hint: OFFLINE_QUALITY_SPECS[value].blurb,
          }))}
          disabled={locked}
          onChange={(quality) => save({ quality })}
        />
        {rules ? (
          <SelectRow
            label="Files per account"
            value={selection}
            options={[
              { value: "all", label: "All" },
              { value: "newest", label: "The newest" },
              { value: "days", label: "The last few days" },
            ]}
            disabled={locked}
            onChange={(next) => save({ selection: next })}
          />
        ) : null}
        {rules && selection === "newest" ? (
          <CommitRow
            label="Newest files per account"
            hint="1 to 100,000."
            keyboard="number-pad"
            value={String(offline.newestCount ?? 200)}
            disabled={locked}
            onCommit={(raw) => saveNumber(raw, (newestCount) => ({ newestCount }))}
          />
        ) : null}
        {rules && selection === "days" ? (
          <CommitRow
            label="Posted in the last (days)"
            hint="1 to 3,650."
            keyboard="number-pad"
            value={String(offline.newestDays ?? 30)}
            disabled={locked}
            onCommit={(raw) => saveNumber(raw, (newestDays) => ({ newestDays }))}
          />
        ) : null}
        {rules ? (
          <Row label="Each account" hint="Thumbnails only, off the phones, or its own quality, files, limit and priority." onPress={() => router.push("/offline-accounts")} />
        ) : null}
      </Group>
      {rules ? (
        <Group title="More options">
          <Disclosure label="What is saved first, and what is skipped">
            <SelectRow
              label="Favorites"
              hint={FAVORITES.find((item) => item.value === offline.favorites)?.hint}
              value={offline.favorites ?? "normal"}
              options={FAVORITES}
              disabled={locked}
              onChange={(favorites) => save({ favorites })}
            />
            <SelectRow
              label="Keep first"
              hint={ORDERS.find((item) => item.value === offline.order)?.hint}
              value={offline.order ?? "newest"}
              options={ORDERS}
              disabled={locked}
              onChange={(order) => save({ order })}
            />
            <SwitchRow label="Include images" value={offline.includeImages ?? true} disabled={locked} onChange={(includeImages) => save({ includeImages })} />
            <SwitchRow label="Include videos" value={offline.includeVideos ?? true} disabled={locked} onChange={(includeVideos) => save({ includeVideos })} />
            <Row
              label="Skip files over a size"
              hint={maxFileMB > 0 ? `Files over ${sizeLabel(maxFileMB)} get no copy.` : "No limit"}
              onPress={
                locked
                  ? undefined
                  : () =>
                    setLimit({
                      title: "Skip files over",
                      value: maxFileMB > 0 ? maxFileMB : null,
                      range: FILE_SIZE_LIMIT,
                      none: "No limit",
                      first: "Larger files get no copy. Each still has its thumbnail.",
                      onSave: (mb) => save({ maxFileMB: mb ?? 0 }),
                    })
              }
            />
            <CommitRow
              label="Skip videos over (minutes)"
              hint="0 for no limit."
              keyboard="number-pad"
              value={String(offline.maxVideoMinutes ?? 0)}
              disabled={locked}
              onCommit={(raw) => saveNumber(raw, (maxVideoMinutes) => ({ maxVideoMinutes }))}
            />
          </Disclosure>
          <Disclosure label="Speed and pauses on the PC">
            <SelectRow
              label="Pictures at once on the PC"
              value={String(offline.imageWorkers ?? 0)}
              options={[{ value: "0", label: "Automatic" }, ...["1", "2", "3", "4", "6", "8"].map((value) => ({ value, label: value }))]}
              disabled={locked}
              onChange={(value) => save({ imageWorkers: Number(value) })}
            />
            <SelectRow
              label="Videos at once on the PC"
              value={String(offline.videoWorkers ?? 1)}
              options={["1", "2", "3", "4"].map((value) => ({ value, label: value }))}
              disabled={locked}
              onChange={(value) => save({ videoWorkers: Number(value) })}
            />
            <SwitchRow
              label="Wait for downloads"
              hint="Videos are converted once a download has finished."
              value={offline.waitForDownloads ?? true}
              disabled={locked}
              onChange={(waitForDownloads) => save({ waitForDownloads })}
            />
            <SwitchRow
              label="Pause picture preparing"
              value={offline.pauseImages ?? false}
              disabled={locked}
              onChange={(pauseImages) => save({ pauseImages })}
            />
            <SwitchRow
              label="Pause video converting"
              value={offline.pauseVideos ?? false}
              disabled={locked}
              onChange={(pauseVideos) => save({ pauseVideos })}
            />
            <Row label="Copies the PC gave up on" hint="The PC tries them all again.">
              <TextButton label="Try again" disabled={locked} onPress={retry} />
            </Row>
            {plugged}
            {graphics}
          </Disclosure>
        </Group>
      ) : (
        <Group title="More options">
          {plugged}
          {graphics}
        </Group>
      )}
      <SizeSheet limit={limit} onClose={() => setLimit(null)} />
    </>
  );
}
