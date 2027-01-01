/** What each row of Settings opens. */
import { use } from "react";
import { StyleSheet } from "react-native";
import { DEVICE_PERMISSION_ORDER, PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { SMOOTH_LISTED } from "@grabberx/shared/lib/smooth-cache";
import { needsSecurePairing } from "../core/api";
import { ALBUM_TRANSITIONS, PINCH_MODES } from "../core/library";
import { counted, LOOKS } from "../core/look";
import { HAPTIC_FEELS, setHaptics, triggerHaptic, useHaptics } from "../state/haptics";
import { useLibrary } from "../state/library-context";
import { useOutbox } from "../state/outbox";
import { useQueue } from "../state/pc-queue";
import { useSettled } from "../ui/apple-stack";
import type { useMessage } from "../ui/bars";
import { SecondaryButton, TextButton } from "../ui/controls";
import { GlassOptions } from "../ui/glass-options";
import { openScreen } from "../ui/go";
import { Disclosure, Group, PageRow, Row, Segmented, StackedRow, SwitchRow } from "../ui/group";
import { useLook } from "../ui/look";
import { MonitorIcon } from "../ui/menu-icons";
import { Text } from "../ui/text";
import { type, useColors } from "../ui/theme";
import { ChooseTab } from "./choose-tab";
import type { TabId } from "./choose-tab";
import { PcDownloads, PcDrive, PcPart, PcSignIn } from "./pc-groups";
import { usePcSettings } from "./pc-settings";
import { PhoneDownloadsSettings } from "./phone-downloads";
import { PhoneDriveGroup } from "./phone-drive";
import { PhoneServicesSettings } from "./phone-services";
import { ProcessedVideos } from "./processed-videos";
import { SmoothSettings } from "./smooth-settings";
import { StorageSettings } from "./storage";
import { confirmUnpair } from "./storage-phone";

/** What opens over the tabs. */
export const PAGE_NAMES = { pc: "PC settings", advanced: "Advanced motion" } as const;
export type PageId = keyof typeof PAGE_NAMES;
export const isPage = (value: unknown): value is PageId => typeof value === "string" && Object.hasOwn(PAGE_NAMES, value);

export function SectionContent({ id, say }: { id: TabId | PageId; say: ReturnType<typeof useMessage>["say"] }) {
  switch (id) {
    case "general":
      return <General />;
    case "downloads":
      return <Downloads />;
    case "motion":
      return <Motion />;
    case "advanced":
      return <SmoothSettings advanced />;
    case "phone":
      return <Phone />;
    case "storage":
      return <Storage say={say} />;
    case "drive":
      return <Drive />;
    case "pc":
      return <PcOnly />;
  }
}

function General() {
  const { prefs, setGroupPosts, setPinchMode, setAlbumTransition } = useLibrary();
  const { look, setLook } = useLook();
  const haptics = useHaptics();
  const form = usePcSettings();
  // The long parts are built once the slide into the screen is over.
  const settled = useSettled();
  return (
    <>
      <Group title="This app">
        {/* Three looks don't fit beside the label on a narrow phone. */}
        <StackedRow label="Look">
          <Segmented label="Look" value={look} options={LOOKS} onChange={setLook} stretch />
        </StackedRow>
        <SwitchRow label="Group a post's files" info="A post's photos and videos show as one tile. For X, Instagram, TikTok and Pixiv." value={prefs.groupPosts} onChange={setGroupPosts} />
        <Row
          label="Pinch to zoom"
          info="Live: every picture follows your fingers. Fade: the Library and albums fade to the next size once your fingers have moved far enough, which is lighter on slower phones."
        >
          <Segmented label="Pinch to zoom" value={prefs.pinchMode} options={PINCH_MODES} onChange={setPinchMode} />
        </Row>
        <Row label="Album transition" info="Zoom: an album opens out of its cover and closes back into it. Slide: it comes in from the side.">
          <Segmented label="Album transition" value={prefs.albumTransition} options={ALBUM_TRANSITIONS} onChange={setAlbumTransition} />
        </Row>
        <SwitchRow
          label="Haptics"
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
                triggerHaptic();
              }}
              stretch
            />
          </StackedRow>
        ) : null}
      </Group>
      {form.mayChange ? (
        <PcPart form={form}>
          <PcSignIn form={form} />
        </PcPart>
      ) : (
        <PcView />
      )}
      {look === "glass" && settled ? <GlassOptions /> : null}
    </>
  );
}

function Downloads() {
  const form = usePcSettings();
  return (
    <>
      <PhoneDownloadsSettings />
      {form.mayChange ? (
        <PcPart form={form}>
          <PcDownloads form={form} />
        </PcPart>
      ) : (
        <PcView />
      )}
    </>
  );
}

function Motion() {
  const choose = use(ChooseTab);
  const settled = useSettled();
  return (
    <>
      <SmoothSettings />
      <Group>
        <Row label="Sizes and limits" hint="In Storage." onPress={() => choose("storage")} />
      </Group>
      {settled ? <ProcessedVideos limit={SMOOTH_LISTED} /> : null}
    </>
  );
}

function Phone() {
  const { session, access, waitingFavorites, unpair } = useLibrary();
  const { away } = usePcSettings();
  const colors = useColors();
  const waiting = useQueue().length + useOutbox().length;
  const insecure = needsSecurePairing(session);
  return (
    <>
      {waiting > 0 ? (
        <Group title="Changes">
          <Row label="Waiting changes" hint={`${counted(waiting, "change")} for your PC.`} onPress={() => openScreen("/waiting")} />
        </Group>
      ) : null}
      <PhoneServicesSettings />
      <Group title="On this phone">
        <Row label="By account" hint="What each account keeps here." onPress={() => openScreen("/phone-storage")} />
      </Group>
      <Group
        title="Connection"
        footer={insecure ? undefined : `Paired with ${session?.baseUrl.replace(/^https?:\/\//, "") ?? ""}`}
        info="The media folder, the gallery-dl path and what this phone may do are set on the PC, in Settings → Phones."
      >
        {insecure ? (
          <Row label="Secure connection" hint="Others on the network could see this phone's traffic. Pair it again; what it saved stays." tone="warn">
            <TextButton label="Pair again" accessibilityLabel="Pair this phone again" onPress={() => openScreen("/pair-again")} />
          </Row>
        ) : null}
        {away ? null : (
          <Disclosure label="What this phone may do" summary={`${DEVICE_PERMISSION_ORDER.filter((permission) => access[permission]).length} of ${DEVICE_PERMISSION_ORDER.length} on`}>
            {DEVICE_PERMISSION_ORDER.map((permission) => (
              <Row key={permission} label={PHONE_PERMISSION_LABEL[permission]}>
                <Text style={[type.body, styles.state, { color: colors.ink2 }]}>{access[permission] ? "On" : "Off"}</Text>
              </Row>
            ))}
          </Disclosure>
        )}
        <Row label="Unpair this phone" hint="Signs it out of the PC and removes what it saved.">
          <SecondaryButton danger label="Unpair" accessibilityLabel="Unpair this phone" onPress={() => confirmUnpair(waitingFavorites, unpair)} />
        </Row>
      </Group>
    </>
  );
}

function Storage({ say }: { say: ReturnType<typeof useMessage>["say"] }) {
  return <StorageSettings form={usePcSettings()} shown say={say} />;
}

function Drive() {
  const { session, access } = useLibrary();
  const form = usePcSettings();
  return (
    <>
      <PhoneDriveGroup session={session} allowed={access.canUseDrive} away={form.away} />
      {form.mayChange ? (
        <PcPart form={form}>
          <PcDrive form={form} />
        </PcPart>
      ) : (
        <PcView />
      )}
    </>
  );
}

/** Stands where the PC's settings would, on a phone that may only look at them. */
function PcView() {
  return (
    <Group>
      <PageRow icon={MonitorIcon} label={PAGE_NAMES.pc} value="View only" onPress={() => openScreen("/settings/pc")} />
    </Group>
  );
}

/** All of the PC's settings at once, for a phone that may only look at them. */
function PcOnly() {
  const form = usePcSettings();
  return (
    <>
      {form.viewOnly}
      <PcPart form={form}>
        <PcDownloads form={form} title="Downloads" />
        <PcSignIn form={form} title="Sign-in" />
        <PcDrive form={form} title="Google Drive" />
      </PcPart>
    </>
  );
}

const styles = StyleSheet.create({ state: { textAlign: "right" } });
