import { router } from "expo-router";
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, Keyboard, ScrollView, StyleSheet, View } from "react-native";
import { DEVICE_PERMISSION_ORDER, PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import { SMOOTH_LISTED } from "@grabberx/shared/lib/smooth-cache";
import { canSmooth } from "../../../../modules/smooth-motion";
import { PINCH_MODES } from "../../../core/library";
import { LOOKS } from "../../../core/look";
import { act, fetchSettings } from "../../../core/api";
import type { PcSettings, Session } from "../../../core/api";
import { IDLE_POLL_MS } from "../../../core/runs";
import { applyChange, changeAction, cookiesPatch, frequencyOfKind, wholeNumber } from "../../../core/settings";
import type { SettingsChange } from "../../../core/settings";
import { BROWSERS } from "../../../download/options";
import { OfflineSheet } from "../../../gallery/offline-sheet";
import { PhoneDownloadsSettings } from "../../../settings/phone-downloads";
import { PhoneServicesSettings } from "../../../settings/phone-services";
import { PhoneStorage } from "../../../settings/phone-storage";
import { ProcessedVideos } from "../../../settings/processed-videos";
import { SmoothSettings } from "../../../settings/smooth-settings";
import { SettingsTabs } from "../../../settings/tabs";
import type { SettingsTab } from "../../../settings/tabs";
import { useLibrary } from "../../../state/library-context";
import { usePc } from "../../../state/use-pc";
import { confirm } from "../../../ui/overlays";
import { useSettled } from "../../../ui/apple-stack";
import { Notice, TextButton } from "../../../ui/controls";
import { PhoneDriveGroup } from "../../../settings/phone-drive";
import { DriveGroup } from "../../../ui/drive-group";
import { GlassOptions } from "../../../ui/glass-options";
import { CommitRow, Group, Row, Segmented, SelectRow, StackedRow, SwitchRow } from "../../../ui/group";
import { Header } from "../../../ui/header";
import { CloudIcon, DownloadCircleIcon, OfflineIcon, PhoneIcon, SettingsIcon, SmoothIcon } from "../../../ui/icons";
import { useLook } from "../../../ui/look";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useHideTabs, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";

type TabId = "general" | "downloads" | "motion" | "phone" | "offline" | "drive";
type Section = "signin" | "downloads" | "schedule" | "offline" | "drive";
type Status = { section: Section; text: string; danger?: boolean };

/** The PC's tabs, in its order. */
const ALL_TABS: ReadonlyArray<SettingsTab<TabId>> = [
  { id: "general", label: "General", Icon: SettingsIcon },
  { id: "downloads", label: "Downloads", Icon: DownloadCircleIcon },
  { id: "motion", label: "Motion", Icon: SmoothIcon },
  { id: "phone", label: "Phone", Icon: PhoneIcon },
  { id: "offline", label: "Offline", Icon: OfflineIcon },
  { id: "drive", label: "Drive", Icon: CloudIcon },
];
const TABS = ALL_TABS.filter((tab) => tab.id !== "motion" || canSmooth);

/** While Drive is on, what it says it is doing changes on its own. */
const DRIVE_POLL_MS = 5000;

// What the PC last said, so the screen opens at its full size the next time and its answer pushes nothing down.
const remembered = new WeakMap<Session, PcSettings>();
let lastTab: TabId = "general";

/**
 * One tab's list. It is built on the first visit and then stays, with its place and anything half typed in it. The
 * sections' bar takes the tab bar's place at the bottom, so the list keeps the same room for it.
 */
function Panel({ shown, children }: { shown: boolean; children: ReactNode }) {
  const tabSpace = useTabSpace();
  return (
    <View style={[styles.fill, !shown && styles.hidden]}>
      <ScrollView contentContainerStyle={[styles.page, { paddingBottom: tabSpace + NOTICE_SPACE }]} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
    </View>
  );
}

export default function SettingsScreen() {
  const { session, access, problem, unpair, changed, prefs, setGroupPosts, setPauseOnBatterySaver, setPinchMode } = useLibrary();
  const colors = useColors();
  const top = useTopSpace();
  const { look, setLook } = useLook();
  const [tab, setTab] = useState<TabId>(lastTab);
  const [visited, setVisited] = useState<ReadonlySet<TabId>>(() => new Set([lastTab]));
  const [offlineSheet, setOfflineSheet] = useState(false);
  const pc = usePc("settings", fetchSettings, (data) => (data?.drive?.enabled ? DRIVE_POLL_MS : data ? null : IDLE_POLL_MS));
  /** What the screen shows while changes are on their way. */
  const [pending, setPending] = useState<PcSettings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const queue = useRef(Promise.resolve());
  const waiting = useRef(0);
  // The long parts are built once the slide into the screen is over.
  const settled = useSettled();
  // The sections are switched from the bottom, within a thumb's reach, where the app's tabs would be.
  useHideTabs(true);

  if (session && pc.data) remembered.set(session, pc.data);
  const shown = pending ?? pc.data ?? (session ? remembered.get(session) : undefined);
  const away = problem?.kind === "unreachable";
  // A remembered answer may be out of date, so nothing is changed from it.
  const locked = !access.canChangeSettings || away || (!pending && !pc.data);

  function choose(next: TabId) {
    // Leaves a field being typed in, so it is saved.
    Keyboard.dismiss();
    lastTab = next;
    setTab(next);
    setVisited((current) => (current.has(next) ? current : new Set([...current, next])));
  }

  /** One at a time and in order, so a quick second change can't be overtaken by the first. */
  function save(section: Section, change: SettingsChange, done = "Saved") {
    if (!session || !shown) return;
    setPending(applyChange(shown, change));
    setStatus(null);
    waiting.current += 1;
    queue.current = queue.current.then(async () => {
      try {
        await act(session, changeAction(change));
        setStatus({ section, text: done });
      } catch (error) {
        setStatus({ section, text: error instanceof Error ? error.message : "That couldn't be saved.", danger: true });
      }
      await pc.reload();
      waiting.current -= 1;
      if (waiting.current === 0) setPending(null);
      // The offline settings decide what the phone collects.
      if (section === "offline") void changed();
    });
  }

  function saveNumber(section: Section, raw: string, change: (value: number) => SettingsChange) {
    const value = wholeNumber(raw);
    if (value === null) setStatus({ section, text: "Use a whole number.", danger: true });
    else save(section, change(value));
  }

  const statusOf = (section: Section) => (status?.section === section ? status : null);

  function confirmUnpair() {
    confirm({
      title: "Unpair this phone?",
      body: "The saved library list, thumbnails and offline copies are removed from the phone. Nothing changes on the PC's files. What this phone downloaded itself stays on it, and shows again once it is paired.",
      action: "Unpair",
      onConfirm: () => void unpair(),
    });
  }

  const settings = shown?.settings;
  const offline = shown?.offline;
  const drive = shown?.drive;
  const frequency = settings?.schedule.frequency;
  const read = settings && offline && frequency ? { settings, offline, frequency } : null;

  /** What stands where the PC's settings go until it has answered. */
  const unread = pc.error ? (
    <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} />
  ) : (
    <ActivityIndicator color={colors.accent} />
  );
  const viewOnly = access.canChangeSettings ? null : (
    <Text style={[type.small, { color: colors.ink2 }]}>
      This phone can only view the PC&apos;s settings. To change them, turn on &quot;{PHONE_PERMISSION_LABEL.canChangeSettings}&quot; for it on the
      PC in Settings → Phones.
    </Text>
  );

  const panels: Record<TabId, () => ReactNode> = {
    general: () => (
      <>
        <Group title="This app">
          {/* Three looks don't fit beside the label on a narrow phone. */}
          <StackedRow label="Look">
            <Segmented label="Look" value={look} options={LOOKS} onChange={setLook} stretch />
          </StackedRow>
          <SwitchRow
            label="Group a post's files"
            hint="Shows a post's photos and videos as one tile. X, Instagram, TikTok and Pixiv."
            value={prefs.groupPosts}
            onChange={setGroupPosts}
          />
          <Row
            label="Pinch to zoom"
            hint={
              prefs.pinchMode === "fade"
                ? "The Library and albums fade to the next size once your fingers have moved far enough. Lighter on slower phones."
                : "Every picture in the Library and albums follows your fingers as you pinch."
            }
          >
            <Segmented label="Pinch to zoom" value={prefs.pinchMode} options={PINCH_MODES} onChange={setPinchMode} />
          </Row>
        </Group>
        {viewOnly}
        {read ? (
          <Group title="Sign-in on the PC" status={statusOf("signin")}>
            <SelectRow
              label="Cookies from"
              value={read.settings.cookies.browser}
              options={BROWSERS}
              disabled={locked}
              onChange={(browser) => save("signin", { settings: cookiesPatch(browser, read.settings.cookies.profile ?? "") })}
            />
            <CommitRow
              wide
              label="Browser profile"
              hint="Optional. Leave empty for the default profile."
              value={read.settings.cookies.profile ?? ""}
              disabled={locked}
              onCommit={(profile) => save("signin", { settings: cookiesPatch(read.settings.cookies.browser, profile) })}
            />
          </Group>
        ) : (
          unread
        )}
        {look === "glass" && settled ? <GlassOptions /> : null}
      </>
    ),

    downloads: () =>
      read ? (
        <>
          {viewOnly}
          <Group title="New downloads" status={statusOf("downloads")}>
            <Row label="Default media">
              <Segmented
                label="Default media"
                value={read.settings.defaultMedia}
                options={[
                  { value: "images", label: "Images", disabled: locked },
                  { value: "videos", label: "Videos", disabled: locked },
                  { value: "all", label: "All", disabled: locked },
                ]}
                onChange={(defaultMedia) => save("downloads", { settings: { defaultMedia } })}
              />
            </Row>
            <Row label="Runs at the same time">
              <Segmented
                label="Runs at the same time"
                value={String(read.settings.concurrency)}
                options={["1", "2", "3"].map((value) => ({ value, label: value, disabled: locked }))}
                onChange={(value) => save("downloads", { settings: { concurrency: Number(value) } })}
              />
            </Row>
            <CommitRow
              label="History retention (runs)"
              hint="Older run records and logs are deleted. Downloaded files are never touched."
              keyboard="number-pad"
              value={String(read.settings.historyRetention)}
              disabled={locked}
              onCommit={(raw) => saveNumber("downloads", raw, (historyRetention) => ({ settings: { historyRetention } }))}
            />
            {read.settings.removeEmptyAccounts === undefined ? null : (
              <SwitchRow
                label="Remove empty accounts"
                hint="Deleting an account's last file moves its folder to the PC's Recycle Bin too."
                value={read.settings.removeEmptyAccounts}
                disabled={locked}
                onChange={(removeEmptyAccounts) => save("downloads", { settings: { removeEmptyAccounts } })}
              />
            )}
          </Group>

          <Group
            title="Automatic updates"
            status={statusOf("schedule")}
            footer="To pause one account, open it and choose Pause automatic updates in its ⋯ menu."
          >
            <SwitchRow
              label="Update on a schedule"
              hint="Checks every account that isn't paused for new files, while grabberX runs on the PC."
              value={read.settings.schedule.enabled}
              disabled={locked}
              onChange={(enabled) => save("schedule", { settings: { schedule: { ...read.settings.schedule, enabled } } })}
            />
            {read.settings.schedule.enabled ? (
              <SelectRow
                label="Frequency"
                value={read.frequency.kind}
                options={[
                  { value: "daily", label: "Every day" },
                  { value: "everyHours", label: "Every few hours" },
                ]}
                disabled={locked}
                onChange={(kind) => save("schedule", { settings: { schedule: { enabled: true, frequency: frequencyOfKind(kind) } } })}
              />
            ) : null}
            {read.settings.schedule.enabled && read.frequency.kind === "daily" ? (
              <CommitRow
                label="Time"
                hint="24-hour, like 03:00."
                keyboard="numbers-and-punctuation"
                value={read.frequency.time}
                disabled={locked}
                onCommit={(time) => save("schedule", { settings: { schedule: { enabled: true, frequency: { kind: "daily", time: time.trim() } } } })}
              />
            ) : null}
            {read.settings.schedule.enabled && read.frequency.kind === "everyHours" ? (
              <CommitRow
                label="Hours between updates"
                hint="1 to 168."
                keyboard="number-pad"
                value={String(read.frequency.hours)}
                disabled={locked}
                onCommit={(raw) =>
                  saveNumber("schedule", raw, (hours) => ({ settings: { schedule: { enabled: true, frequency: { kind: "everyHours", hours } } } }))
                }
              />
            ) : null}
          </Group>
        </>
      ) : (
        unread
      ),

    motion: () => (
      <>
        <SmoothSettings />
        <ProcessedVideos limit={SMOOTH_LISTED} />
      </>
    ),

    phone: () => (
      <>
        <PhoneDownloadsSettings />
        <PhoneServicesSettings />
        <PhoneStorage />
        <Group
          title="What this phone may do"
          footer="Turn these on or off on the PC in Settings → Phones. The gallery-dl path, the media folder and pairing are changed there too."
        >
          {DEVICE_PERMISSION_ORDER.map((permission) => (
            <Row key={permission} label={PHONE_PERMISSION_LABEL[permission]}>
              <Text style={[type.body, { color: colors.ink2 }]}>{away ? "—" : access[permission] ? "On" : "Off"}</Text>
            </Row>
          ))}
        </Group>
        <Group title="Connection" footer={`Paired with ${session?.baseUrl.replace(/^https?:\/\//, "") ?? ""}`}>
          <Row label="Unpair this phone">
            <TextButton label="Unpair" accessibilityLabel="Unpair this phone" onPress={confirmUnpair} />
          </Row>
        </Group>
      </>
    ),

    offline: () => (
      <>
        <Group title="On this phone">
          <Row label="Offline on this phone">
            <TextButton label="Open" accessibilityLabel="Open offline on this phone" onPress={() => setOfflineSheet(true)} />
          </Row>
          <SwitchRow
            label="Pause offline saving in Battery Saver"
            hint="Copies and thumbnails wait while Android's Battery Saver is on."
            value={prefs.pauseOnBatterySaver}
            onChange={setPauseOnBatterySaver}
          />
        </Group>
        {viewOnly}
        {read ? (
          <Group title="Copies made by the PC" status={statusOf("offline")}>
            <SwitchRow
              label="Allow offline sync on paired phones"
              hint="The PC prepares smaller copies of your library, newest first, and paired phones collect them when online."
              value={read.offline.enabled}
              disabled={locked}
              onChange={(enabled) => save("offline", { offline: { enabled } })}
            />
            <SelectRow
              label="Offline copy quality"
              hint={OFFLINE_QUALITY_SPECS[read.offline.quality].blurb}
              value={read.offline.quality}
              options={OFFLINE_QUALITIES.map((value) => ({ value, label: OFFLINE_QUALITY_SPECS[value].label, hint: OFFLINE_QUALITY_SPECS[value].blurb }))}
              disabled={locked}
              onChange={(quality) => save("offline", { offline: { quality } })}
            />
            <CommitRow
              label="Phone storage limit (MB)"
              hint="500–50,000 MB. The phone keeps the newest files that fit."
              keyboard="number-pad"
              value={String(read.offline.phoneBudgetMB)}
              disabled={locked}
              onCommit={(raw) => saveNumber("offline", raw, (phoneBudgetMB) => ({ offline: { phoneBudgetMB } }))}
            />
            <CommitRow
              label="PC cache limit (MB)"
              hint="256–100,000 MB. Copies stop at the smaller of this and the phone limit."
              keyboard="number-pad"
              value={String(read.offline.pcCacheMB)}
              disabled={locked}
              onCommit={(raw) => saveNumber("offline", raw, (pcCacheMB) => ({ offline: { pcCacheMB } }))}
            />
            <SwitchRow
              label="Only prepare while plugged in"
              hint="Pauses preparing while a laptop is on battery. Desktop PCs always count as plugged in."
              value={read.offline.onlyWhenPluggedIn}
              disabled={locked}
              onChange={(onlyWhenPluggedIn) => save("offline", { offline: { onlyWhenPluggedIn } })}
            />
            {read.offline.gpuAllVideos !== undefined ? (
              <SwitchRow
                label="Use the graphics card for all videos"
                hint="Off, only videos over 4 minutes use it. On is easier on the PC's processor, but copies may be larger."
                value={read.offline.gpuAllVideos}
                disabled={locked}
                onChange={(gpuAllVideos) => save("offline", { offline: { gpuAllVideos } })}
              />
            ) : null}
          </Group>
        ) : (
          unread
        )}
      </>
    ),

    drive: () => (
      <>
        {!read ? (
          unread
        ) : drive ? (
          <>
            {viewOnly}
            <DriveGroup
              drive={drive}
              locked={locked}
              status={statusOf("drive")}
              onSave={(patch) => save("drive", { drive: patch })}
              onCacheLimit={(raw) => saveNumber("drive", raw, (cacheLimitMB) => ({ drive: { cacheLimitMB } }))}
              onUploads={(raw) => saveNumber("drive", raw, (uploadConcurrency) => ({ drive: { uploadConcurrency } }))}
              onSync={() => save("drive", { driveAction: "drive.sync" }, "Sync started")}
              onClearCache={() => save("drive", { driveAction: "drive.clearCache" }, "Cache cleared")}
            />
          </>
        ) : (
          <Notice text="Update grabberX on the PC to set up Google Drive from here." />
        )}
        <PhoneDriveGroup allowed={access.canUseDrive} away={away} />
      </>
    ),
  };

  return (
    <Screen
      keyboard
      header={<Header title="Settings" back={{ label: "Library", onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }} />}
      floating={
        <>
          <SettingsTabs tabs={TABS} current={tab} onChange={choose} />
          <ProblemNotice />
        </>
      }
    >
      <View style={[styles.fill, { paddingTop: top }]}>
        {TABS.map(({ id }) =>
          visited.has(id) ? (
            <Panel key={id} shown={id === tab}>
              {panels[id]()}
            </Panel>
          ) : null,
        )}
      </View>
      <OfflineSheet open={offlineSheet} onClose={() => setOfflineSheet(false)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
  page: { paddingHorizontal: space.screen, paddingTop: space.medium, gap: space.section },
});
