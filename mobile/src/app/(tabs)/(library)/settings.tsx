import { router } from "expo-router";
import { useRef, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet } from "react-native";
import { DEVICE_PERMISSION_ORDER, PHONE_PERMISSION_LABEL } from "@/lib/mobile-actions";
import { OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@/lib/offline";
import { canSmooth } from "../../../../modules/smooth-motion";
import { LOOKS } from "../../../core/look";
import { act, fetchSettings } from "../../../core/api";
import type { PcSettings, Session } from "../../../core/api";
import { IDLE_POLL_MS } from "../../../core/runs";
import { applyChange, changeAction, cookiesPatch, frequencyOfKind, wholeNumber } from "../../../core/settings";
import type { SettingsChange } from "../../../core/settings";
import { BROWSERS } from "../../../download/options";
import { OfflineSheet } from "../../../gallery/offline-sheet";
import { useLibrary } from "../../../state/library-context";
import { usePc } from "../../../state/use-pc";
import { confirm } from "../../../ui/overlays";
import { useSettled } from "../../../ui/apple-stack";
import { Notice, TextButton } from "../../../ui/controls";
import { DriveGroup } from "../../../ui/drive-group";
import { GlassOptions } from "../../../ui/glass-options";
import { CommitRow, Group, Row, Segmented, SelectRow, SwitchRow } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { useLook } from "../../../ui/look";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";

type Section = "downloads" | "runs" | "schedule" | "offline" | "drive";
type Status = { section: Section; text: string; danger?: boolean };

/** While Drive is on, what it says it is doing changes on its own. */
const DRIVE_POLL_MS = 5000;

// What the PC last said, so the screen opens at its full size the next time and its answer pushes nothing down.
const remembered = new WeakMap<Session, PcSettings>();

export default function SettingsScreen() {
  const { session, access, problem, unpair, changed, prefs, setGroupPosts, setPauseOnBatterySaver } = useLibrary();
  const colors = useColors();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const { look, setLook } = useLook();
  const [offlineSheet, setOfflineSheet] = useState(false);
  const pc = usePc("settings", fetchSettings, (data) => (data?.drive?.enabled ? DRIVE_POLL_MS : data ? null : IDLE_POLL_MS));
  /** What the screen shows while changes are on their way. */
  const [pending, setPending] = useState<PcSettings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const queue = useRef(Promise.resolve());
  const waiting = useRef(0);

  if (session && pc.data) remembered.set(session, pc.data);
  const shown = pending ?? pc.data ?? (session ? remembered.get(session) : undefined);
  const away = problem?.kind === "unreachable";
  // A remembered answer may be out of date, so nothing is changed from it.
  const locked = !access.canChangeSettings || away || (!pending && !pc.data);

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
      body: "The saved library list, thumbnails and offline copies are removed from the phone. Nothing changes on the PC's files.",
      action: "Unpair",
      onConfirm: () => void unpair(),
    });
  }

  const settings = shown?.settings;
  const offline = shown?.offline;
  const drive = shown?.drive;
  const frequency = settings?.schedule.frequency;
  // With the PC's settings shown, what follows them is far below the screen: it is built once the slide is over.
  const settled = useSettled();
  const below = settled || !settings;

  return (
    <Screen
      keyboard
      header={<Header back={{ label: "Library", onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }} />}
      floating={<ProblemNotice />}
    >
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + NOTICE_SPACE }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle
          title="Settings"
          subtitle={access.canChangeSettings ? "The PC's settings. A change applies on the PC at once." : "The PC's settings. This phone can only view them."}
          inset={false}
        />

        {!settings || !offline || !frequency ? (
          pc.error ? (
            <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} />
          ) : (
            <ActivityIndicator color={colors.accent} />
          )
        ) : (
          <>
            <Group title="Downloads" status={statusOf("downloads")}>
              <Row label="Default media">
                <Segmented
                  label="Default media"
                  value={settings.defaultMedia}
                  options={[
                    { value: "images", label: "Images", disabled: locked },
                    { value: "videos", label: "Videos", disabled: locked },
                    { value: "all", label: "All", disabled: locked },
                  ]}
                  onChange={(defaultMedia) => save("downloads", { settings: { defaultMedia } })}
                />
              </Row>
              <SelectRow
                label="Cookies from"
                value={settings.cookies.browser}
                options={BROWSERS}
                disabled={locked}
                onChange={(browser) => save("downloads", { settings: cookiesPatch(browser, settings.cookies.profile ?? "") })}
              />
              <CommitRow
                wide
                label="Browser profile"
                hint="Optional. Leave empty for the default profile."
                value={settings.cookies.profile ?? ""}
                disabled={locked}
                onCommit={(profile) => save("downloads", { settings: cookiesPatch(settings.cookies.browser, profile) })}
              />
            </Group>

            <Group title="Runs" status={statusOf("runs")}>
              <Row label="Runs at the same time">
                <Segmented
                  label="Runs at the same time"
                  value={String(settings.concurrency)}
                  options={["1", "2", "3"].map((value) => ({ value, label: value, disabled: locked }))}
                  onChange={(value) => save("runs", { settings: { concurrency: Number(value) } })}
                />
              </Row>
              <CommitRow
                label="History retention (runs)"
                hint="Older run records and logs are deleted. Downloaded files are never touched."
                keyboard="number-pad"
                value={String(settings.historyRetention)}
                disabled={locked}
                onCommit={(raw) => saveNumber("runs", raw, (historyRetention) => ({ settings: { historyRetention } }))}
              />
            </Group>

            <Group
              title="Automatic updates"
              status={statusOf("schedule")}
              footer="To pause one account, open it and choose Pause automatic updates in its ⋯ menu."
            >
              <SwitchRow
                label="Update on a schedule"
                hint="Checks every account that isn't paused for new files, while grabberX runs on the PC."
                value={settings.schedule.enabled}
                disabled={locked}
                onChange={(enabled) => save("schedule", { settings: { schedule: { ...settings.schedule, enabled } } })}
              />
              {settings.schedule.enabled ? (
                <SelectRow
                  label="Frequency"
                  value={frequency.kind}
                  options={[
                    { value: "daily", label: "Every day" },
                    { value: "everyHours", label: "Every few hours" },
                  ]}
                  disabled={locked}
                  onChange={(kind) => save("schedule", { settings: { schedule: { enabled: true, frequency: frequencyOfKind(kind) } } })}
                />
              ) : null}
              {settings.schedule.enabled && frequency.kind === "daily" ? (
                <CommitRow
                  label="Time"
                  hint="24-hour, like 03:00."
                  keyboard="numbers-and-punctuation"
                  value={frequency.time}
                  disabled={locked}
                  onCommit={(time) => save("schedule", { settings: { schedule: { enabled: true, frequency: { kind: "daily", time: time.trim() } } } })}
                />
              ) : null}
              {settings.schedule.enabled && frequency.kind === "everyHours" ? (
                <CommitRow
                  label="Hours between updates"
                  hint="1 to 168."
                  keyboard="number-pad"
                  value={String(frequency.hours)}
                  disabled={locked}
                  onCommit={(raw) =>
                    saveNumber("schedule", raw, (hours) => ({ settings: { schedule: { enabled: true, frequency: { kind: "everyHours", hours } } } }))
                  }
                />
              ) : null}
            </Group>

            <Group title="Offline on phones" status={statusOf("offline")}>
              <SwitchRow
                label="Allow offline sync on paired phones"
                hint="The PC prepares smaller copies of your library, newest first, and paired phones collect them when online."
                value={offline.enabled}
                disabled={locked}
                onChange={(enabled) => save("offline", { offline: { enabled } })}
              />
              <SelectRow
                label="Offline copy quality"
                hint={OFFLINE_QUALITY_SPECS[offline.quality].blurb}
                value={offline.quality}
                options={OFFLINE_QUALITIES.map((value) => ({ value, label: OFFLINE_QUALITY_SPECS[value].label, hint: OFFLINE_QUALITY_SPECS[value].blurb }))}
                disabled={locked}
                onChange={(quality) => save("offline", { offline: { quality } })}
              />
              <CommitRow
                label="Phone storage limit (MB)"
                hint="500–50,000 MB. The phone keeps the newest files that fit."
                keyboard="number-pad"
                value={String(offline.phoneBudgetMB)}
                disabled={locked}
                onCommit={(raw) => saveNumber("offline", raw, (phoneBudgetMB) => ({ offline: { phoneBudgetMB } }))}
              />
              <CommitRow
                label="PC cache limit (MB)"
                hint="256–100,000 MB. Copies stop at the smaller of this and the phone limit."
                keyboard="number-pad"
                value={String(offline.pcCacheMB)}
                disabled={locked}
                onCommit={(raw) => saveNumber("offline", raw, (pcCacheMB) => ({ offline: { pcCacheMB } }))}
              />
              <SwitchRow
                label="Only prepare while plugged in"
                hint="Pauses preparing while a laptop is on battery. Desktop PCs always count as plugged in."
                value={offline.onlyWhenPluggedIn}
                disabled={locked}
                onChange={(onlyWhenPluggedIn) => save("offline", { offline: { onlyWhenPluggedIn } })}
              />
              {offline.gpuAllVideos !== undefined ? (
                <SwitchRow
                  label="Use the graphics card for all videos"
                  hint="Off, only videos over 4 minutes use it. On is easier on the PC's processor, but copies may be larger."
                  value={offline.gpuAllVideos}
                  disabled={locked}
                  onChange={(gpuAllVideos) => save("offline", { offline: { gpuAllVideos } })}
                />
              ) : null}
            </Group>

            {drive && below ? (
              <DriveGroup
                drive={drive}
                locked={locked}
                status={statusOf("drive")}
                onSave={(patch) => save("drive", { drive: patch })}
                onCacheLimit={(raw) => saveNumber("drive", raw, (cacheLimitMB) => ({ drive: { cacheLimitMB } }))}
                onSync={() => save("drive", { driveAction: "drive.sync" }, "Sync started")}
                onClearCache={() => save("drive", { driveAction: "drive.clearCache" }, "Cache cleared")}
              />
            ) : null}
          </>
        )}

        {below ? (
          <>
            <Group
              title="This phone"
              footer="Turn these on or off on the PC in Settings → Phones. The gallery-dl path, the media folder and pairing are changed there too."
            >
              {DEVICE_PERMISSION_ORDER.map((permission) => (
                <Row key={permission} label={PHONE_PERMISSION_LABEL[permission]}>
                  <Text style={[type.body, { color: colors.ink2 }]}>{away ? "—" : access[permission] ? "On" : "Off"}</Text>
                </Row>
              ))}
            </Group>

            <Group title="This app" footer={`Paired with ${session?.baseUrl.replace(/^https?:\/\//, "") ?? ""}`}>
              <Row label="Look">
                <Segmented label="Look" value={look} options={LOOKS} onChange={setLook} />
              </Row>
              <SwitchRow
                label="Group a post's files"
                hint="Shows a post's photos and videos as one tile. X, Instagram, TikTok and Pixiv."
                value={prefs.groupPosts}
                onChange={setGroupPosts}
              />
              {canSmooth ? (
                <Row label="Smooth motion" hint="Adds frames to videos played on this phone.">
                  <TextButton label="Open" accessibilityLabel="Open smooth motion settings" onPress={() => router.push("/smooth")} />
                </Row>
              ) : null}
              <Row label="Offline on this phone">
                <TextButton label="Open" accessibilityLabel="Open offline on this phone" onPress={() => setOfflineSheet(true)} />
              </Row>
              <SwitchRow
                label="Pause offline saving in Battery Saver"
                hint="Copies and thumbnails wait while Android's Battery Saver is on."
                value={prefs.pauseOnBatterySaver}
                onChange={setPauseOnBatterySaver}
              />
              <Row label="Unpair this phone">
                <TextButton label="Unpair" accessibilityLabel="Unpair this phone" onPress={confirmUnpair} />
              </Row>
            </Group>

            {look === "glass" ? <GlassOptions /> : null}
          </>
        ) : null}
      </ScrollView>
      <OfflineSheet open={offlineSheet} onClose={() => setOfflineSheet(false)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
});
