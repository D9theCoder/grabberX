import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { duplicateWord } from "@grabberx/shared/lib/duplicates";
import type { DuplicateGroup, Fingerprinted } from "@grabberx/shared/lib/duplicates";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { act, fetchDuplicates } from "../../../core/api";
import { BADGE, cornerInset } from "../../../core/badges";
import { asIndexFile, scanLine, stillThere } from "../../../core/duplicates";
import { useFileActions } from "../../../gallery/use-file-actions";
import { Thumb } from "../../../gallery/thumb";
import { useLibrary } from "../../../state/library-context";
import { keepAnswer, keptAnswer } from "../../../state/kept-answers";
import { useChange } from "../../../state/use-change";
import { useAct, usePc } from "../../../state/use-pc";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { BadgeWord } from "../../../ui/badge";
import { Notice, PrimaryButton, SecondaryButton } from "../../../ui/controls";
import { Header } from "../../../ui/header";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { Text } from "../../../ui/text";
import { space, type, useColors, useShape } from "../../../ui/theme";
import { Loading } from "../../../ui/loading";

/** While the PC is looking, how often to ask how far it got. */
const RUNNING_POLL_MS = 1000;
/** Groups drawn at once; a library with thousands of copies shows more on request. */
const PAGE = 30;
const ACROSS = 3;

const files = (count: number) => `${formatCount(count)} ${count === 1 ? "file" : "files"}`;
const groupKey = (group: DuplicateGroup) => group.files.map((file) => file.id).join("\0");

/** The PC's duplicate finder, from the phone: look, pick the copy to keep, delete the rest. */
export default function DuplicatesScreen() {
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const onScroll = useTabScroll();
  const colors = useColors();
  const { access, listing } = useLibrary();
  const pc = usePc("duplicates", fetchDuplicates, (data) => (data?.state === "running" ? RUNNING_POLL_MS : null));
  const { busy, message, perform, away } = useAct();
  const actions = useFileActions();
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [shown, setShown] = useState(PAGE);
  const listed = useMemo(() => new Map((listing?.files ?? []).map((file) => [file.id, file])), [listing]);
  const { whyNotChange } = useChange();
  // Away, what the PC found last, less what isn't in the library any more.
  const scan = useMemo(() => (away ? stillThere(keptAnswer("duplicates"), listed) : pc.data), [away, listed, pc.data]);
  useEffect(() => {
    if (pc.data?.state === "done") keepAnswer("duplicates", pc.data);
  }, [pc.data]);
  const noDelete = whyNotChange("canManageFiles");

  async function start() {
    setShown(PAGE);
    setKeep({});
    await perform("scan", (session) => act(session, { action: "duplicates.scan" }));
    await pc.reload();
  }

  function removeSpares(spares: readonly Fingerprinted[]) {
    const chosen = spares.map((file) => asIndexFile(file, listed));
    const blocked = actions.blockedFor(chosen).remove;
    if (blocked) {
      actions.say(blocked, true);
      return;
    }
    actions.removeAll(chosen, () => void pc.reload());
  }

  const back = { label: "Library", onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) };
  let body;
  if (away && !scan) {
    body = <Notice text="Your PC finds the duplicates, and it can't be reached right now. Once it has looked, this phone keeps what it found." />;
  } else if (scan === null) {
    body = <Notice text="Update grabberX on the PC to look for duplicates from here." />;
  } else if (!scan) {
    body = pc.error ? <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} /> : <Loading />;
  } else {
    const running = scan.state === "running";
    const groups = scan.state === "done" ? scan.groups : [];
    const Start = scan.state === "done" ? SecondaryButton : PrimaryButton;
    body = (
      <>
        <View style={styles.intro}>
          <Text accessibilityLiveRegion="polite" style={[type.small, { color: scan.state === "failed" ? colors.danger : colors.ink2 }]}>
            {scanLine(scan)}
            {away && scan.state === "done" ? ` Your PC found them ${formatRelative(new Date(scan.finishedAt).toISOString())}.` : ""}
          </Text>
          <Start
            label={scan.state === "idle" ? "Find duplicates" : "Look again"}
            busy={running || busy !== null}
            disabled={away || running || busy !== null || !access.canManageFiles}
            onPress={() => void start()}
          />
          {away ? <Text style={[type.small, { color: colors.ink2 }]}>Looking again needs your PC.</Text> : null}
          {noDelete ? <Text style={[type.small, { color: colors.ink2 }]}>{noDelete}</Text> : null}
          {message ? <Text style={[type.small, { color: message.danger ? colors.danger : colors.ink2 }]}>{message.text}</Text> : null}
        </View>
        {groups.slice(0, shown).map((group) => {
          const key = groupKey(group);
          const kept = group.files.some((file) => file.id === keep[key]) ? keep[key]! : group.files[0]!.id;
          return (
            <Group
              key={key}
              group={group}
              kept={kept}
              listed={listed}
              locked={actions.busy || noDelete !== null}
              onKeep={(id) => setKeep((current) => ({ ...current, [key]: id }))}
              onDelete={() => removeSpares(group.files.filter((file) => file.id !== kept))}
            />
          );
        })}
        {groups.length > shown ? <SecondaryButton label="Show more groups" onPress={() => setShown((count) => count + PAGE)} /> : null}
      </>
    );
  }

  return (
    <Screen header={<Header title="Duplicates" back={back} />} floating={<ProblemNotice message={actions.message} />}>
      <ScrollView onScroll={onScroll} scrollEventThrottle={16} contentContainerStyle={[styles.page, { paddingTop: top + space.medium, paddingBottom: tabSpace + NOTICE_SPACE }]}>{body}</ScrollView>
    </Screen>
  );
}

function Group({
  group,
  kept,
  listed,
  locked,
  onKeep,
  onDelete,
}: {
  group: DuplicateGroup;
  kept: string;
  listed: ReadonlyMap<string, OfflineIndexFile>;
  locked: boolean;
  onKeep: (id: string) => void;
  onDelete: () => void;
}) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - 2 * space.screen - (ACROSS - 1) * space.small) / ACROSS);
  const spares = group.files.filter((file) => file.id !== kept);
  const freed = spares.reduce((sum, file) => sum + file.size, 0);
  return (
    <View style={styles.group}>
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={[type.label, { color: colors.ink }]}>
          {duplicateWord(group)}
        </Text>
        <Text style={[type.small, styles.fill, { color: colors.ink2 }]}>
          {files(group.files.length)} · {formatBytes(freed)} to free
        </Text>
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel="File to keep" style={styles.tiles}>
        {group.files.map((file) => (
          <Candidate key={file.id} file={asIndexFile(file, listed)} found={file} size={tile} kept={file.id === kept} onKeep={() => onKeep(file.id)} />
        ))}
      </View>
      <SecondaryButton
        danger
        label={`Delete the other ${spares.length === 1 ? "one" : formatCount(spares.length)}`}
        disabled={locked}
        onPress={onDelete}
      />
    </View>
  );
}

function Candidate({ file, found, size, kept, onKeep }: { file: OfflineIndexFile; found: Fingerprinted; size: number; kept: boolean; onKeep: () => void }) {
  const colors = useColors();
  const shape = useShape();
  const inset = cornerInset(shape.field - RING, shape.badge);
  const facts = [found.width && found.height ? `${found.width} × ${found.height}` : null, formatBytes(found.size)].filter(Boolean).join(" · ");
  return (
    <View style={{ width: size, gap: space.tight }}>
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: kept }}
        accessibilityLabel={`Keep ${found.account}, ${file.filename}, ${facts}`}
        onPress={onKeep}
        style={[
          styles.square,
          { width: size, height: size, borderRadius: shape.field, backgroundColor: colors.sunken, borderColor: kept ? colors.accent : "transparent" },
          !kept && styles.quiet,
        ]}
      >
        <Thumb file={file} />
        {kept ? (
          <View style={[styles.keep, { top: inset, left: inset, backgroundColor: colors.accent, borderRadius: shape.badge }]}>
            <BadgeWord style={{ color: colors.onAccent }}>Keep</BadgeWord>
          </View>
        ) : null}
      </Pressable>
      <Text numberOfLines={1} style={[type.small, { color: colors.ink }]}>
        {found.account}
      </Text>
      <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
        {facts}
      </Text>
    </View>
  );
}

/** Round the file to keep, and as wide round the others. */
const RING = 3;

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
  intro: { gap: space.medium },
  group: { gap: space.small },
  heading: { flexDirection: "row", alignItems: "baseline", gap: space.small },
  fill: { flex: 1 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: space.small },
  square: { overflow: "hidden", borderWidth: RING },
  quiet: { opacity: 0.8 },
  keep: { position: "absolute", height: BADGE.height, justifyContent: "center", paddingHorizontal: 6 },
});
