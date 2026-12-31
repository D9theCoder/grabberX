import { router } from "expo-router";
import { createContext, memo, startTransition, use, useCallback, useDeferredValue, useEffect, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Keyboard, ScrollView, StyleSheet, View } from "react-native";
import { DEVICE_PERMISSION_ORDER, PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { SMOOTH_LISTED } from "@grabberx/shared/lib/smooth-cache";
import { STORY_UPDATES } from "@grabberx/shared/lib/spec";
import { STORY_UPDATE_HINTS, STORY_UPDATE_LABELS } from "@grabberx/shared/lib/stories";
import { canSmooth } from "../../../modules/smooth-motion";
import { ALBUM_TRANSITIONS, PINCH_MODES } from "../../core/library";
import { LOOKS } from "../../core/look";
import { needsSecurePairing } from "../../core/api";
import { cookiesPatch, frequencyOfKind } from "../../core/settings";
import { BROWSERS } from "../../download/options";
import { CaptionFillRow } from "../../settings/captions";
import { usePcSettings } from "../../settings/pc-settings";
import { PhoneDownloadsSettings } from "../../settings/phone-downloads";
import { PhoneServicesSettings } from "../../settings/phone-services";
import { ProcessedVideos } from "../../settings/processed-videos";
import { SmoothSettings } from "../../settings/smooth-settings";
import { StorageSettings } from "../../settings/storage";
import { SettingsTabs } from "../../settings/tabs";
import type { SettingsTab } from "../../settings/tabs";
import { counted } from "../../core/look";
import { useLibrary } from "../../state/library-context";
import { useOutbox } from "../../state/outbox";
import { useQueue } from "../../state/pc-queue";
import { HAPTIC_FEELS, setHaptics, triggerHaptic, useHaptics } from "../../state/haptics";
import { useSettled } from "../../ui/apple-stack";
import { Notice, TextButton } from "../../ui/controls";
import { PhoneDriveGroup } from "../../settings/phone-drive";
import { DriveGroup } from "../../ui/drive-group";
import { GlassOptions } from "../../ui/glass-options";
import { openScreen, settingsBackLabel } from "../../ui/go";
import { CommitRow, Group, Row, Segmented, SelectRow, StackedRow, SwitchRow } from "../../ui/group";
import { Header } from "../../ui/header";
import { CloudIcon, DiskIcon, DownloadCircleIcon, PhoneIcon, SettingsIcon, SmoothIcon } from "../../ui/icons";
import { useLook } from "../../ui/look";
import { NOTICE_SPACE, ProblemNotice, useMessage } from "../../ui/bars";
import { Screen, useTopSpace } from "../../ui/screen";
import { useHideTabs, useTabSpace } from "../../ui/tab-space";
import { space, type, useColors } from "../../ui/theme";
import { Text } from "../../ui/text";

type TabId = "general" | "downloads" | "motion" | "phone" | "storage" | "drive";

/** The PC's tabs, in its order. */
const ALL_TABS: ReadonlyArray<SettingsTab<TabId>> = [
  { id: "general", label: "General", Icon: SettingsIcon },
  { id: "downloads", label: "Downloads", Icon: DownloadCircleIcon },
  { id: "motion", label: "Motion", Icon: SmoothIcon },
  { id: "phone", label: "Phone", Icon: PhoneIcon },
  { id: "storage", label: "Storage", Icon: DiskIcon },
  { id: "drive", label: "Drive", Icon: CloudIcon },
];
const TABS = ALL_TABS.filter((tab) => tab.id !== "motion" || canSmooth);

let lastTab: TabId = "general";

/** Whether the panel round this is the one on screen, for what works only while it is looked at. */
const PanelShown = createContext(true);

/** The PC's own settings on a page that has others too. Without the PC they say that they are as it told them last. */
function PcPart({ away, children }: { away: boolean; children: ReactNode }) {
  return (
    <View style={styles.part}>
      {away ? <PcAway /> : null}
      {children}
    </View>
  );
}

function PcAway() {
  const colors = useColors();
  return <Text style={[type.small, { color: colors.ink2 }]}>Your PC can&apos;t be reached. These are its settings as it told them last, and what you change is told to it when it&apos;s back.</Text>;
}

/**
 * One tab's list. It is built once and then stays, with its place and anything half typed in it. The sections' bar takes
 * the tab bar's place at the bottom, so the list keeps the same room for it.
 */
function Panel({ shown, render }: { shown: boolean; render: () => ReactNode }) {
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  return (
    <PanelShown value={shown}>
      <View style={[styles.fill, !shown && styles.hidden]}>
        <ScrollView contentContainerStyle={[styles.page, { paddingTop: top + space.medium, paddingBottom: tabSpace + NOTICE_SPACE }]} keyboardShouldPersistTaps="handled">
          <PanelContent shown={shown} render={render} />
        </ScrollView>
      </View>
    </PanelShown>
  );
}

/**
 * A panel out of sight isn't drawn again: with every section built, each answer of the PC and each switch redrew all six.
 * It is drawn as things are now the moment it is shown.
 */
const PanelContent = memo(
  function PanelContent({ render }: { shown: boolean; render: () => ReactNode }) {
    return render();
  },
  (_, next) => !next.shown,
);

/** Its sizes are read only while it is in front. */
function StoragePanel(props: Omit<ComponentProps<typeof StorageSettings>, "shown">) {
  return <StorageSettings {...props} shown={use(PanelShown)} />;
}

/** Asks the PC again and again, so it waits for the first time its section is opened. */
function ProcessedPanel() {
  const shown = use(PanelShown);
  const [seen, setSeen] = useState(shown);
  if (shown && !seen) setSeen(true);
  return seen ? <ProcessedVideos limit={SMOOTH_LISTED} /> : null;
}

export default function SettingsScreen() {
  const [chosen, setChosen] = useState<TabId>(lastTab);
  // The lens moves with the press. The section follows as soon as it is ready, without holding the lens up.
  const section = useDeferredValue(chosen);
  const { message, say } = useMessage();
  const [backLabel] = useState(settingsBackLabel);
  // The sections are switched from the bottom, within a thumb's reach, where the app's tabs would be.
  useHideTabs(true);

  const choose = useCallback((next: TabId) => {
    // Leaves a field being typed in, so it is saved.
    Keyboard.dismiss();
    lastTab = next;
    setChosen(next);
  }, []);

  return (
    <Screen
      keyboard
      header={<Header settings={false} title="Settings" back={{ label: backLabel, onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }} />}
      floating={
        <>
          <Sections tabs={TABS} current={chosen} onChange={choose} />
          <ProblemNotice message={message} />
        </>
      }
    >
      <Panels section={section} choose={choose} say={say} />
    </Screen>
  );
}

const Sections = memo(SettingsTabs<TabId>);

const Panels = memo(function Panels({ section, choose, say }: { section: TabId; choose: (next: TabId) => void; say: ReturnType<typeof useMessage>["say"] }) {
  const { session, access, prefs, setGroupPosts, setPinchMode, setAlbumTransition } = useLibrary();
  const haptics = useHaptics();
  const colors = useColors();
  const { look, setLook } = useLook();
  const form = usePcSettings();
  const waiting = useQueue().length + useOutbox().length;
  const { shown, locked, away, save, saveNumber, statusOf, unread, viewOnly } = form;
  // The long parts are built once the slide into the screen is over.
  const settled = useSettled();
  const [built, setBuilt] = useState<ReadonlySet<TabId>>(() => new Set([section]));
  if (!built.has(section)) setBuilt(new Set([...built, section]));
  // The other sections are built one by one while nothing else goes on, so that opening one only has to show it.
  useEffect(() => {
    if (!settled) return;
    const next = TABS.find(({ id }) => !built.has(id));
    if (!next) return;
    const idle = requestIdleCallback(() => startTransition(() => setBuilt((current) => new Set([...current, next.id]))));
    return () => cancelIdleCallback(idle);
  }, [settled, built]);

  const settings = shown?.settings;
  const drive = shown?.drive;
  const frequency = settings?.schedule.frequency;
  const read = settings && frequency ? { settings, frequency } : null;

  const toStorage = (label: string, hint: string) => <Row label={label} hint={hint} onPress={() => choose("storage")} />;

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
          <Row
            label="Album transition"
            hint={
              prefs.albumTransition === "slide"
                ? "Albums slide in from the side when opened from the Library or Offline."
                : "An album opens out of its cover picture and closes back into it."
            }
          >
            <Segmented label="Album transition" value={prefs.albumTransition} options={ALBUM_TRANSITIONS} onChange={setAlbumTransition} />
          </Row>
          <SwitchRow
            label="Haptics"
            hint="Subtle vibration when scrolling the strip, pinching or picking."
            value={haptics.on}
            onChange={(on) => {
              setHaptics({ on });
              if (on) triggerHaptic();
            }}
          />
          {haptics.on ? (
            <StackedRow label="Haptic strength">
              <Segmented
                label="Haptic strength"
                value={haptics.feel}
                options={HAPTIC_FEELS}
                onChange={(feel) => {
                  setHaptics({ feel });
                  triggerHaptic(feel);
                }}
                stretch
              />
            </StackedRow>
          ) : null}
        </Group>
        <PcPart away={away}>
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
        </PcPart>
        {look === "glass" && settled ? <GlassOptions /> : null}
      </>
    ),

    downloads: () =>
      read ? (
        <>
          {away ? <PcAway /> : null}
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

          {read.settings.saveCaptions === undefined ? null : (
            <Group title="Captions" status={statusOf("captions")} footer="Search finds posts by the words in them.">
              <SwitchRow
                label="Save captions"
                hint="Every download on the PC keeps the words of its posts."
                value={read.settings.saveCaptions}
                disabled={locked}
                onChange={(saveCaptions) => save("captions", { settings: { saveCaptions } })}
              />
              {away ? null : <CaptionFillRow />}
            </Group>
          )}

          {read.settings.storyUpdates === undefined ? null : (
            <Group title="Stories" status={statusOf("stories")}>
              <SelectRow
                label="Stories in updates"
                hint={STORY_UPDATE_HINTS[read.settings.storyUpdates]}
                value={read.settings.storyUpdates}
                options={STORY_UPDATES.map((value) => ({ value, label: STORY_UPDATE_LABELS[value] }))}
                disabled={locked}
                onChange={(storyUpdates) => save("stories", { settings: { storyUpdates } })}
              />
            </Group>
          )}
        </>
      ) : (
        unread
      ),

    motion: () => (
      <>
        <SmoothSettings />
        <Group title="Storage">
          {toStorage("Sizes and limits", away ? "Limits and Clear for smooth videos on this phone." : "Limits and Clear for smooth videos on this phone and on the PC.")}
        </Group>
        <ProcessedPanel />
      </>
    ),

    phone: () => (
      <>
        <PhoneDownloadsSettings />
        <PhoneServicesSettings />
        <Group title="On this phone">
          <Row label="By account" hint="What each account keeps here, with this phone's own downloads, and a way to free it up." onPress={() => openScreen("/phone-storage")} />
          {toStorage("Storage", "Sizes, limits, and how to clear what is saved here.")}
        </Group>
        {away ? null : (
          <Group
            title="What this phone may do"
            footer="Turn these on or off on the PC in Settings → Phones. The gallery-dl path, the media folder and pairing are changed there too."
          >
            {DEVICE_PERMISSION_ORDER.map((permission) => (
              <Row key={permission} label={PHONE_PERMISSION_LABEL[permission]}>
                <Text style={[type.body, { color: colors.ink2 }]}>{access[permission] ? "On" : "Off"}</Text>
              </Row>
            ))}
          </Group>
        )}
        {waiting > 0 ? (
          <Group title="Changes">
            <Row label="Waiting changes" hint={`${counted(waiting, "change")} for your PC.`} onPress={() => openScreen("/waiting")} />
          </Group>
        ) : null}
        <Group
          title="Connection"
          footer={
            needsSecurePairing(session)
              ? "This phone was paired before grabberX used a secure connection, so others on the network could see its traffic, and it can't use Google Drive away from the PC. Pair it again with the same PC; what it has saved stays."
              : `Paired with ${session?.baseUrl.replace(/^https?:\/\//, "") ?? ""}`
          }
        >
          {needsSecurePairing(session) ? (
            <Row label="Secure connection">
              <TextButton label="Pair again" accessibilityLabel="Pair this phone again" onPress={() => openScreen("/pair-again")} />
            </Row>
          ) : null}
          {toStorage("Unpair this phone", "In Storage, under App data.")}
        </Group>
      </>
    ),

    storage: () => <StoragePanel form={form} say={say} />,

    drive: () => (
      <>
        <PcPart away={away}>
          {!read ? (
            unread
          ) : drive ? (
            <>
              {viewOnly}
              <DriveGroup
                // What it was doing then says nothing of now.
                drive={away ? { ...drive, sync: undefined, headline: "Google Drive sync goes on when your PC runs.", detail: null } : drive}
                locked={locked}
                status={statusOf("drive")}
                onSave={(patch) => save("drive", { drive: patch })}
                onSync={() => save("drive", { driveAction: "drive.sync" }, "Sync started")}
                onStorage={() => choose("storage")}
              />
            </>
          ) : (
            <Notice text="Update grabberX on the PC to set up Google Drive from here." />
          )}
        </PcPart>
        <PhoneDriveGroup session={session} allowed={access.canUseDrive} away={away} />
      </>
    ),
  };

  return (
    <View style={styles.fill}>
      {/* All of them, so the PC's own section only goes out of sight with it. */}
      {TABS.map(({ id }) => (built.has(id) ? <Panel key={id} shown={id === section} render={panels[id]} /> : null))}
    </View>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
  part: { gap: space.section },
  page: { paddingHorizontal: space.screen, gap: space.section },
});
