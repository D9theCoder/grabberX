/** The pages behind Settings → Storage → What to save: the files this phone keeps by itself, and when it saves. */
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { sizeLabel } from "@grabberx/shared/lib/storage";
import { DEFAULT_KEEP } from "../core/keep";
import type { KeepMedia, KeepPrefs } from "../core/keep";
import type { KeepSnapshot } from "../core/keep-engine";
import { keptOnPurpose } from "../core/storage";
import { useKeepSnapshot } from "../state/keep";
import { mayShowNotification } from "../state/phone";
import { useLibrary } from "../state/library-context";
import { TextButton } from "../ui/controls";
import { openScreen } from "../ui/go";
import { AtOnceRow, Disclosure, Group, Row, Segmented, StackedRow, SwitchRow } from "../ui/group";
import { confirm } from "../ui/overlays";

const OPENED: { value: "off" | KeepMedia; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "images", label: "Photos" },
  { value: "videos", label: "Videos" },
  { value: "both", label: "All" },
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
        onPress={() => openScreen("/offline-accounts")}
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
        <AtOnceRow
          label="Files saved at once"
          hint="Kept files and thumbnails. More is faster on a fast network, and keeps this phone and the PC busier."
          value={choices.workers}
          onChange={(workers) => change({ workers })}
          onReset={choices.workers === DEFAULT_KEEP.workers ? null : () => change({ workers: DEFAULT_KEEP.workers })}
        />
      </Disclosure>
    </Group>
  );
}

/** Settings → Storage → When to save: what saving on this phone waits for. */
export function WhenSettings() {
  const { prefs, setPauseOnBatterySaver, setSaveOptions } = useLibrary();
  return (
    <Group footer="These hold thumbnails and kept files alike. Save all thumbnails, in Storage, starts at once whatever they say.">
      <SwitchRow
        label="Save in the background"
        hint="Goes on after you leave grabberX, with a notification. New files are looked for about every hour, on Wi-Fi only."
        value={prefs.saveInBackground}
        onChange={(saveInBackground) => {
          setSaveOptions({ saveInBackground });
          if (saveInBackground) void mayShowNotification();
        }}
      />
      <SwitchRow
        label="Only on Wi-Fi"
        hint="Saving waits for a network that isn't metered."
        value={prefs.onlyUnmetered}
        onChange={(onlyUnmetered) => setSaveOptions({ onlyUnmetered })}
      />
      <SwitchRow
        label="Only while charging"
        hint="Saving waits for a charger."
        value={prefs.onlyWhenCharging}
        onChange={(onlyWhenCharging) => setSaveOptions({ onlyWhenCharging })}
      />
      <SwitchRow
        label="Pause in Battery Saver"
        hint="Saving waits while Android's Battery Saver is on."
        value={prefs.pauseOnBatterySaver}
        onChange={setPauseOnBatterySaver}
      />
    </Group>
  );
}
