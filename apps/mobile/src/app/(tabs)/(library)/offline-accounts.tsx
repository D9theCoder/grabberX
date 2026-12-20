import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import { accountRuleOf, describeAccountRule, OFFLINE_ACCOUNT_MODE_LABELS, OFFLINE_ACCOUNT_MODES, OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import type { OfflineAccountRule, PhoneOfflineSettings } from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";
import { ACCOUNT_LIMIT, sizeLabel } from "@grabberx/shared/lib/storage";
import { act, fetchSettings } from "../../../core/api";
import { keptAccountOf, ORIGINALS } from "../../../core/keep";
import type { KeepAccount, KeepMedia } from "../../../core/keep";
import { useLibrary } from "../../../state/library-context";
import { usePc } from "../../../state/use-pc";
import { rememberAnchor } from "../../../ui/anchor";
import { NOTICE_SPACE, ProblemNotice, useMessage } from "../../../ui/bars";
import { TextButton } from "../../../ui/controls";
import { CommitRow, Group, Row, Segmented, SelectRow, StackedRow } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { ChevronIcon } from "../../../ui/icons";
import { Sheet } from "../../../ui/overlays";
import { Screen, useTopSpace } from "../../../ui/screen";
import { SizeSheet } from "../../../ui/size-limit";
import type { SizeLimit } from "../../../ui/size-limit";
import { useHideTabs, useTabSpace } from "../../../ui/tab-space";
import { Text } from "../../../ui/text";
import { space, type, useColors, useShape } from "../../../ui/theme";

const SAME = "same";
const KEEP_CHOICES = [
  { value: "off", label: "No", hint: "Only what other choices keep." },
  { value: "all", label: "Every file", hint: "The whole account, as it grows." },
  { value: "50", label: "Newest 50" },
  { value: "200", label: "Newest 200" },
  { value: "1000", label: "Newest 1,000" },
] as const;
type KeepChoice = (typeof KEEP_CHOICES)[number]["value"];

const QUALITIES = OFFLINE_QUALITIES.map((value) => ({ value, label: OFFLINE_QUALITY_SPECS[value].label }));

const MEDIA: { value: KeepMedia; label: string }[] = [
  { value: "both", label: "All" },
  { value: "images", label: "Photos" },
  { value: "videos", label: "Videos" },
];

function keepChoiceOf(rule: KeepAccount | null): KeepChoice {
  if (!rule) return "off";
  if (rule.newest === null) return "all";
  return KEEP_CHOICES.find((choice) => choice.value === String(rule.newest))?.value ?? "200";
}

function phoneLine(rule: KeepAccount | null): string | null {
  if (!rule) return null;
  const what = rule.media === "images" ? "photos" : rule.media === "videos" ? "videos" : "files";
  return rule.newest === null ? `Every ${what.slice(0, -1)} kept here` : `Newest ${formatCount(rule.newest)} ${what} kept here`;
}

/** Settings → Storage → Kept files → By account, and Copies made by the PC → Each account: what every account does on the phones, and what this phone keeps of it. */
export default function OfflineAccountsScreen() {
  const { listing, prefs, keepAccount, session, access, problem } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  useHideTabs(true);
  const { message, say } = useMessage(false);
  const pc = usePc("settings", fetchSettings, () => null);
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState<SizeLimit | null>(null);
  const [pending, setPending] = useState<PhoneOfflineSettings["accountRules"] | null>(null);
  const queue = useRef(Promise.resolve());

  const offline = pc.data?.offline;
  const rules = pending ?? offline?.accountRules;
  // A PC from before account rules sends none, and takes none.
  const pcRules = rules !== undefined;
  const locked = !access.canChangeSettings || problem?.kind === "unreachable" || !pcRules;
  const folders = useMemo(() => (listing?.accounts ?? []).map((account) => account.folder).sort(compareNames), [listing]);

  function savePc(folder: string, rule: OfflineAccountRule | null) {
    if (!session || !rules) return;
    const key = folder.toLowerCase();
    const others = Object.fromEntries(Object.entries(rules).filter(([name]) => name.toLowerCase() !== key));
    setPending(rule ? { ...others, [folder]: rule } : others);
    queue.current = queue.current.then(async () => {
      try {
        await act(session, { action: "offline.save", patch: { accountRule: { folder, rule } } });
      } catch (error) {
        say(error instanceof Error ? error.message : "That couldn't be saved.", true);
      }
      await pc.reload();
      setPending(null);
    });
  }

  function changePc(folder: string, next: Partial<OfflineAccountRule>) {
    const merged = { mode: "inherit" as const, ...(rules ? accountRuleOf({ accountRules: rules }, folder) : undefined), ...next };
    const rule = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)) as OfflineAccountRule;
    savePc(folder, rule.mode === "inherit" && Object.keys(rule).length === 1 ? null : rule);
  }

  const header = (
    <View style={[styles.head, { paddingTop: top }]}>
      <LargeTitle title="Each account" subtitle={`${formatCount(folders.length)} ${folders.length === 1 ? "account" : "accounts"}`} />
      {!access.canChangeSettings ? (
        <Text style={[type.small, styles.note, { color: colors.ink2 }]}>
          This phone can only view the PC&apos;s choices. What it keeps for itself can still be changed.
        </Text>
      ) : null}
    </View>
  );

  const rule = open && rules ? accountRuleOf({ accountRules: rules }, open) : undefined;
  const kept = open ? keptAccountOf(prefs.keep, open) : null;
  const quality = kept?.quality ?? ORIGINALS;

  return (
    <Screen
      header={<Header back={{ label: "Settings", onPress: () => (router.canGoBack() ? router.back() : router.replace("/settings")) }} />}
      floating={<ProblemNotice message={message} />}
    >
      <FlashList
        data={folders}
        keyExtractor={(folder) => folder}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingBottom: tabSpace + NOTICE_SPACE }}
        renderItem={({ item }) => (
          <AccountRow
            folder={item}
            pc={pcRules ? describeAccountRule(rules ? accountRuleOf({ accountRules: rules }, item) : undefined) : null}
            phone={phoneLine(keptAccountOf(prefs.keep, item))}
            fill={colors.sunken}
            radius={shape.field}
            onPress={(anchor) => {
              rememberAnchor(anchor);
              setOpen(item);
            }}
          />
        )}
      />

      <Sheet solid open={open !== null} onClose={() => setOpen(null)}>
        {open ? (
          <View style={styles.sheet}>
            <View style={styles.titleRow}>
              <Text accessibilityRole="header" numberOfLines={1} style={[type.title, styles.title, { color: colors.ink }]}>
                {open}
              </Text>
              <TextButton label="Done" onPress={() => setOpen(null)} />
            </View>

            <Group title="On this phone" footer="From the PC at home, or Google Drive while away. Smaller sizes come from the PC only.">
              <SelectRow
                label="Keep here"
                value={keepChoiceOf(kept)}
                options={KEEP_CHOICES}
                onChange={(choice) =>
                  keepAccount(open, choice === "off" ? null : { ...kept, media: kept?.media ?? "both", newest: choice === "all" ? null : Number(choice) })
                }
              />
              {kept ? (
                <StackedRow label="Which files">
                  <Segmented label="Which files to keep" value={kept.media} options={MEDIA} onChange={(media) => keepAccount(open, { ...kept, media })} stretch />
                </StackedRow>
              ) : null}
              {kept && kept.media !== "videos" ? (
                <SelectRow label="Photo quality" value={quality.image} options={QUALITIES} onChange={(image) => keepAccount(open, { ...kept, quality: { ...quality, image } })} />
              ) : null}
              {kept && kept.media !== "images" ? (
                <SelectRow label="Video quality" value={quality.video} options={QUALITIES} onChange={(video) => keepAccount(open, { ...kept, quality: { ...quality, video } })} />
              ) : null}
            </Group>

            {pcRules ? (
              <Group title="Copies from the PC">
                <SelectRow
                  label="On phones"
                  value={rule?.mode ?? "inherit"}
                  options={OFFLINE_ACCOUNT_MODES.map((value) => ({ value, label: OFFLINE_ACCOUNT_MODE_LABELS[value] }))}
                  disabled={locked}
                  onChange={(mode) => changePc(open, { mode })}
                />
                <SelectRow
                  label="Quality"
                  value={rule?.quality ?? SAME}
                  options={[{ value: SAME, label: "Same as the rest" }, ...OFFLINE_QUALITIES.map((value) => ({ value, label: OFFLINE_QUALITY_SPECS[value].label }))]}
                  disabled={locked}
                  onChange={(value) => changePc(open, { quality: value === SAME ? undefined : (value as OfflineAccountRule["quality"]) })}
                />
                <SelectRow
                  label="Media"
                  value={rule?.media ?? SAME}
                  options={[
                    { value: SAME, label: "Same as the rest" },
                    { value: "both", label: "Photos and videos" },
                    { value: "images", label: "Photos only" },
                    { value: "videos", label: "Videos only" },
                  ]}
                  disabled={locked}
                  onChange={(value) => changePc(open, { media: value === SAME ? undefined : (value as OfflineAccountRule["media"]) })}
                />
                <SelectRow
                  label="Files"
                  value={rule?.selection ?? SAME}
                  options={[
                    { value: SAME, label: "Same as the rest" },
                    { value: "all", label: "All" },
                    { value: "newest", label: "The newest" },
                    { value: "days", label: "The last few days" },
                  ]}
                  disabled={locked}
                  onChange={(value) => changePc(open, { selection: value === SAME ? undefined : (value as OfflineAccountRule["selection"]) })}
                />
                {rule?.selection === "newest" ? (
                  <CommitRow
                    label="How many"
                    hint="1 to 100,000. Empty follows the rest."
                    keyboard="number-pad"
                    value={rule.newestCount ? String(rule.newestCount) : ""}
                    disabled={locked}
                    onCommit={(raw) => changePc(open, { newestCount: wholeOrUndefined(raw) })}
                  />
                ) : null}
                {rule?.selection === "days" ? (
                  <CommitRow
                    label="Days"
                    hint="1 to 3,650. Empty follows the rest."
                    keyboard="number-pad"
                    value={rule.newestDays ? String(rule.newestDays) : ""}
                    disabled={locked}
                    onCommit={(raw) => changePc(open, { newestDays: wholeOrUndefined(raw) })}
                  />
                ) : null}
                <Row
                  label="Its own limit"
                  hint={rule?.budgetMB ? `Its copies take ${sizeLabel(rule.budgetMB)} at most on each phone.` : "None. It shares the room with the rest."}
                  onPress={
                    locked
                      ? undefined
                      : () =>
                          setLimit({
                            title: "Limit for this account on each phone",
                            value: rule?.budgetMB ?? null,
                            range: ACCOUNT_LIMIT,
                            none: "No limit",
                            first: "Copies of this account past it are removed from each phone. The PC keeps every file.",
                            onSave: (mb) => changePc(open, { budgetMB: mb ?? undefined }),
                          })
                  }
                />
                <StackedRow label="Priority" hint="High gets room before other accounts when not everything fits.">
                  <Segmented
                    label="Priority"
                    value={rule?.priority ?? "normal"}
                    options={[
                      { value: "high", label: "High", disabled: locked },
                      { value: "normal", label: "Normal", disabled: locked },
                      { value: "low", label: "Low", disabled: locked },
                    ]}
                    onChange={(priority) => changePc(open, { priority: priority === "normal" ? undefined : priority })}
                    stretch
                  />
                </StackedRow>
              </Group>
            ) : (
              <Text style={[type.small, { color: colors.ink2 }]}>
                {offline ? "Update grabberX on the PC to choose what each account does there." : "The PC's choices show once it can be reached."}
              </Text>
            )}
          </View>
        ) : null}
      </Sheet>
      <SizeSheet limit={limit} onClose={() => setLimit(null)} />
    </Screen>
  );
}

function AccountRow({
  folder,
  pc,
  phone,
  fill,
  radius,
  onPress,
}: {
  folder: string;
  pc: string | null;
  phone: string | null;
  fill: string;
  radius: number;
  onPress: (anchor: ViewInstance | null) => void;
}) {
  const colors = useColors();
  const row = useRef<ViewInstance>(null);
  return (
    <Pressable
      ref={row}
      accessibilityRole="button"
      accessibilityLabel={[folder, pc, phone].filter(Boolean).join(", ")}
      onPress={() => onPress(row.current)}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.fill : fill, borderRadius: radius }]}
    >
      <View style={styles.names}>
        <Text numberOfLines={1} style={[type.body, { color: colors.ink }]}>
          {folder}
        </Text>
        {pc ? (
          <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
            {pc}
          </Text>
        ) : null}
        {phone ? (
          <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
            {phone}
          </Text>
        ) : null}
      </View>
      <ChevronIcon color={colors.ink3} size={14} />
    </Pressable>
  );
}

/** A whole number of 1 or more, or undefined for an empty or unusable field. */
function wholeOrUndefined(raw: string): number | undefined {
  const value = Number(raw.trim());
  return raw.trim() !== "" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

const styles = StyleSheet.create({
  head: { gap: space.section, paddingBottom: space.medium },
  note: { paddingHorizontal: space.screen },
  sheet: { paddingHorizontal: 16, paddingTop: 8, gap: space.section },
  titleRow: { flexDirection: "row", alignItems: "center" },
  title: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: space.small, marginHorizontal: space.screen, marginBottom: 2, paddingHorizontal: space.medium, paddingVertical: 10 },
  names: { flex: 1, gap: 2 },
});
