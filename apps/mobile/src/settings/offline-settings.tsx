/**
 * Settings → Offline: what this phone does by itself (when it saves, how many at once, the whole files it keeps), and
 * the PC's choices for the copies it prepares, which a phone with "Can change settings" may change.
 */
import { router } from "expo-router";
import { useSyncExternalStore } from "react";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import {
  OFFLINE_PRESETS,
  OFFLINE_QUALITIES,
  OFFLINE_QUALITY_SPECS,
} from "@grabberx/shared/lib/offline";
import type { OfflineFavorites, OfflineOrder, OfflineSettingsPatch, PhoneOfflineSettings } from "@grabberx/shared/lib/offline";
import { KEEP_OPENED_LIMITS } from "../core/keep";
import type { KeepMedia, KeepPrefs } from "../core/keep";
import type { KeepEngine, KeepSnapshot } from "../core/keep-engine";
import { useLibrary } from "../state/library-context";
import { TextButton } from "../ui/controls";
import { CommitRow, Disclosure, Group, Row, Segmented, SelectRow, StackedRow, SwitchRow } from "../ui/group";
import { confirm } from "../ui/overlays";

const NO_KEEP = () => () => {};
const EMPTY: KeepSnapshot = { held: 0, bytes: 0, wanted: 0, missing: 0, unavailable: 0, outdated: false, current: null, waiting: null };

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

function useKept(keep: KeepEngine | null): KeepSnapshot {
  return useSyncExternalStore(keep?.subscribe ?? NO_KEEP, () => keep?.snapshot() ?? EMPTY);
}

function keptLine(state: KeepSnapshot): string {
  const here = `${formatCount(state.held)} ${state.held === 1 ? "file" : "files"}, ${formatBytes(state.bytes)}`;
  if (state.waiting === "storage") return `${here}. This phone is out of storage.`;
  if (state.waiting === "charging") return `${here}. Waiting for a charger.`;
  if (state.waiting === "unmetered") return `${here}. Waiting for Wi-Fi.`;
  if (state.current) return `${here}. Saving ${state.current}.`;
  if (state.missing > 0 && state.outdated) return `${here}. Update grabberX on the PC to save smaller files.`;
  if (state.missing > 0 && state.unavailable === state.missing) return `${here}. ${formatCount(state.missing)} more once the PC or Google Drive can be reached.`;
  if (state.missing > 0) return `${here}. ${formatCount(state.missing)} still to save.`;
  return `${here}.`;
}

/** What this phone does by itself, whether or not it may change the PC's settings. */
export function OfflinePhoneSettings({ onOpenSheet }: { onOpenSheet: () => void }) {
  const { prefs, keep, setKeep, setPauseOnBatterySaver, setSyncOptions, clearKept, sync } = useLibrary();
  const kept = useKept(keep);
  const choices = prefs.keep;
  const pinned = Object.keys(choices.pinned).length;
  const accounts = Object.keys(choices.accounts).length;
  const change = (next: Partial<KeepPrefs>) => setKeep((current) => ({ ...current, ...next }));

  return (
    <>
      <Group title="On this phone">
        <Row label="Offline on this phone">
          <TextButton label="Open" accessibilityLabel="Open offline on this phone" onPress={onOpenSheet} />
        </Row>
        <StackedRow label="Saved at once" hint="Copies from the PC fetched side by side. More is faster on a fast network.">
          <Segmented
            label="Copies saved at once"
            value={String(prefs.syncWorkers) as (typeof AT_ONCE)[number]}
            options={AT_ONCE.map((value) => ({ value, label: value }))}
            onChange={(value) => setSyncOptions({ syncWorkers: Number(value) })}
            stretch
          />
        </StackedRow>
        <SwitchRow
          label="Pause offline saving in Battery Saver"
          hint="Copies, thumbnails and kept files wait while Android's Battery Saver is on."
          value={prefs.pauseOnBatterySaver}
          onChange={setPauseOnBatterySaver}
        />
        <SwitchRow
          label="Only while charging"
          hint="Saving waits for a charger."
          value={prefs.onlyWhenCharging}
          onChange={(onlyWhenCharging) => setSyncOptions({ onlyWhenCharging })}
        />
        <SwitchRow
          label="Only on Wi-Fi"
          hint="Saving waits for a network that isn't metered."
          value={prefs.onlyUnmetered}
          onChange={(onlyUnmetered) => setSyncOptions({ onlyUnmetered })}
        />
        <Row label="Copies the PC couldn't send" hint="Ask for them all again now, instead of waiting.">
          <TextButton label="Try again" disabled={!sync} onPress={() => sync?.retryFailed()} />
        </Row>
      </Group>

      <Group
        title="Keep on this phone"
        footer="Saved by this phone itself: from the PC at home, or from Google Drive while you're away when this phone may view it. Smaller sizes come from the PC only."
      >
        <Row label="Kept here" hint={keptLine(kept)}>
          <TextButton
            label="Clear"
            accessibilityLabel="Clear the files kept on this phone"
            disabled={kept.held === 0}
            onPress={() =>
              confirm({
                title: "Clear kept files?",
                body: "The files kept on this phone are removed. Those you still choose to keep are saved again; the PC keeps everything.",
                action: "Clear",
                onConfirm: clearKept,
              })
            }
          />
        </Row>
        <StackedRow label="Keep what I open" hint="A file looked at in the viewer is saved here too. The oldest go first once their room is full.">
          <Segmented label="Keep what I open" value={choices.autoOpened} options={OPENED} onChange={(autoOpened) => change({ autoOpened })} stretch />
        </StackedRow>
        {choices.autoOpened === "off" ? null : (
          <SelectRow
            label="Room for opened files"
            value={String(choices.openedLimitMB)}
            options={KEEP_OPENED_LIMITS.map((mb) => ({ value: String(mb), label: formatBytes(mb * 1024 * 1024) }))}
            onChange={(value) => change({ openedLimitMB: Number(value) })}
          />
        )}
        <SwitchRow
          label="Keep favorites"
          hint="Every file of a favorite post, saved here as it is starred."
          value={choices.favorites}
          onChange={(favorites) => change({ favorites })}
        />
        <Row label="By account" hint={accounts > 0 ? `${formatCount(accounts)} kept` : "Keep every file of an account, or its newest."}>
          <TextButton label="Choose" accessibilityLabel="Choose accounts to keep" onPress={() => router.push("/offline-accounts")} />
        </Row>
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
        <StackedRow label="Kept files saved at once">
          <Segmented
            label="Kept files saved at once"
            value={String(choices.workers) as "1" | "2" | "3" | "4"}
            options={(["1", "2", "3", "4"] as const).map((value) => ({ value, label: value }))}
            onChange={(value) => change({ workers: Number(value) })}
            stretch
          />
        </StackedRow>
      </Group>
    </>
  );
}

/** The PC's offline choices, as the PC's own Settings → Offline has them. */
export function OfflinePcSettings({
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
  return (
    <Group title="Copies made by the PC" status={status}>
      <SwitchRow
        label="Make offline copies for phones"
        hint="The PC prepares copies of your library, and paired phones collect them when online. Off only stops these copies: browsing, the Google Drive cache and the smooth-motion cache have their own settings."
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
        <>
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
          {selection === "newest" ? (
            <CommitRow
              label="Newest files per account"
              hint="1 to 100,000."
              keyboard="number-pad"
              value={String(offline.newestCount ?? 200)}
              disabled={locked}
              onCommit={(raw) => saveNumber(raw, (newestCount) => ({ newestCount }))}
            />
          ) : null}
          {selection === "days" ? (
            <CommitRow
              label="Posted in the last (days)"
              hint="1 to 3,650."
              keyboard="number-pad"
              value={String(offline.newestDays ?? 30)}
              disabled={locked}
              onCommit={(raw) => saveNumber(raw, (newestDays) => ({ newestDays }))}
            />
          ) : null}
          <SwitchRow label="Include images" value={offline.includeImages ?? true} disabled={locked} onChange={(includeImages) => save({ includeImages })} />
          <SwitchRow label="Include videos" value={offline.includeVideos ?? true} disabled={locked} onChange={(includeVideos) => save({ includeVideos })} />
          <Row label="Each account" hint="Thumbnails only, off the phones, or its own quality, files, limit and priority.">
            <TextButton label="Choose" accessibilityLabel="Choose what each account does" onPress={() => router.push("/offline-accounts")} />
          </Row>
        </>
      ) : null}
      <CommitRow
        label="Phone storage limit (MB)"
        hint="500 or more. The phone keeps what fits, in the order the PC plans."
        keyboard="number-pad"
        value={String(offline.phoneBudgetMB)}
        disabled={locked}
        onCommit={(raw) => saveNumber(raw, (phoneBudgetMB) => ({ phoneBudgetMB }))}
      />
      <CommitRow
        label="PC cache limit (MB)"
        hint="256 or more. Copies stop at the smaller of this and the phone limit."
        keyboard="number-pad"
        value={String(offline.pcCacheMB)}
        disabled={locked}
        onCommit={(raw) => saveNumber(raw, (pcCacheMB) => ({ pcCacheMB }))}
      />
      {rules ? (
        <Disclosure label="More choices">
          <CommitRow
            label="Skip files over (MB)"
            hint="0 for no limit."
            keyboard="number-pad"
            value={String(offline.maxFileMB ?? 0)}
            disabled={locked}
            onCommit={(raw) => saveNumber(raw, (maxFileMB) => ({ maxFileMB }))}
          />
          <CommitRow
            label="Skip videos over (minutes)"
            hint="0 for no limit."
            keyboard="number-pad"
            value={String(offline.maxVideoMinutes ?? 0)}
            disabled={locked}
            onCommit={(raw) => saveNumber(raw, (maxVideoMinutes) => ({ maxVideoMinutes }))}
          />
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
        </Disclosure>
      ) : null}
      <SwitchRow
        label="Only prepare while plugged in"
        hint="Pauses preparing while a laptop is on battery. Desktop PCs always count as plugged in."
        value={offline.onlyWhenPluggedIn}
        disabled={locked}
        onChange={(onlyWhenPluggedIn) => save({ onlyWhenPluggedIn })}
      />
      {offline.gpuAllVideos !== undefined ? (
        <SwitchRow
          label="Use the graphics card for all videos"
          hint="Off, only videos over 4 minutes use it. On is easier on the PC's processor, but copies may be larger."
          value={offline.gpuAllVideos}
          disabled={locked}
          onChange={(gpuAllVideos) => save({ gpuAllVideos })}
        />
      ) : null}
    </Group>
  );
}
