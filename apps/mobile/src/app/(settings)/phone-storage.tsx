import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import { formatBytes } from "@grabberx/shared/lib/format";
import { counted } from "../../core/look";
import { isPhoneOnly, phoneCopyOf } from "../../core/phone-files";
import { keptAccountOf } from "../../core/keep";
import { filesByAccount } from "../../core/library";
import { askKeep } from "../../gallery/keep-sheet";
import { accountsOnPhone, onPhoneSummary } from "../../core/phone-storage";
import type { AccountOnPhone } from "../../core/phone-storage";
import { deletePhoneFiles } from "../../../modules/phone-downloads";
import { useLibrary } from "../../state/library-context";
import { openAlbumFrom } from "../../gallery/album-origin";
import { rememberAnchor } from "../../ui/anchor";
import { useBarScroll } from "../../ui/bar-title";
import { NOTICE_SPACE, ProblemNotice, useMessage } from "../../ui/bars";
import { Group, SwitchRow } from "../../ui/group";
import { Header } from "../../ui/header";
import { ChevronIcon } from "../../ui/icons";
import { PressGround } from "../../ui/motion";
import { AlbumIcon, BinIcon, EraseIcon, KeepIcon } from "../../ui/menu-icons";
import { afterClosing, confirm, Menu, SheetHeading, SheetRow } from "../../ui/overlays";
import { Screen, useTopSpace } from "../../ui/screen";
import { useHideTabs, useTabSpace } from "../../ui/tab-space";
import { Text } from "../../ui/text";
import { space, type, useColors, useShape } from "../../ui/theme";

const NO_SYNC = () => () => {};
const NO_SNAPSHOT = () => null;

const keyOf = (entry: AccountOnPhone) => entry.folder;

/** Settings → Phone → By account: what each account keeps here, and a way to free it. */
export default function PhoneStorageScreen() {
  const { listing, keep, prefs, setPhoneBadge, keepAccount } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const under = useBarScroll();
  useHideTabs(true);
  const { message, say } = useMessage(false);
  // Files come and go while this is open, so the counts follow them.
  const keptState = useSyncExternalStore(keep?.subscribe ?? NO_SYNC, keep?.snapshot ?? NO_SNAPSHOT);
  const [acting, setActing] = useState<{ folder: string; open: boolean } | null>(null);

  const entries = useMemo(
    () =>
      accountsOnPhone(listing?.files ?? [], {
        original: (file) => phoneCopyOf(file.id)?.size ?? null,
        isPhoneOnly: (file) => isPhoneOnly(file.id),
        kept: (file) => keep?.bytesOf(file) ?? null,
      }),
    // `keptState` stands for the kept files, which `keep` reads.
    [listing, keep, keptState],
  );

  const total = entries.reduce((sum, entry) => ({ files: sum.files + entry.files, bytes: sum.bytes + entry.bytes }), { files: 0, bytes: 0 });
  const entry = acting ? entries.find((item) => item.folder === acting.folder) : undefined;
  const close = () => setActing((current) => (current ? { ...current, open: false } : null));
  const choose = afterClosing(close);

  async function deleteOriginals(account: AccountOnPhone, files: AccountOnPhone["backedUp"], said: string) {
    const pairs = files.map((file): [string, string] => [account.folder, file.id.slice(account.folder.length + 1)]);
    try {
      await deletePhoneFiles(pairs);
      say(said);
    } catch {
      say("Those files couldn't be removed from this phone. Try again.", true);
    }
  }

  function freeUp(account: AccountOnPhone) {
    confirm({
      title: `Free up ${formatBytes(account.backedUpBytes)}?`,
      body: `${counted(account.backedUp.length, "file")} this phone downloaded for ${account.folder} ${account.backedUp.length === 1 ? "is" : "are"} removed from it. The PC keeps ${account.backedUp.length === 1 ? "its own" : "its own copies"}.`,
      action: "Free up",
      onConfirm: () => void deleteOriginals(account, account.backedUp, `Freed ${formatBytes(account.backedUpBytes)}`),
    });
  }

  function deleteOnly(account: AccountOnPhone) {
    confirm({
      title: `Delete ${counted(account.only.length, "file")} for good?`,
      body: `Only this phone has ${account.only.length === 1 ? "this file" : "these files"} from ${account.folder}. Once deleted, ${account.only.length === 1 ? "it" : "they"} can't be brought back.`,
      action: "Delete",
      onConfirm: () => void deleteOriginals(account, account.only, `Deleted ${counted(account.only.length, "file")}`),
    });
  }

  const header = (
    <View style={[styles.head, { paddingTop: top + space.medium }]}>
      <View style={styles.inset}>
        <Group>
          <SwitchRow
            label="Mark photos on this phone"
            info="A phone icon marks files kept on this phone. A clock icon marks files cached because you opened them, which are removed when their limit is reached."
            value={prefs.phoneBadge}
            onChange={setPhoneBadge}
          />
        </Group>
      </View>
      {entries.length === 0 ? (
        <Text style={[type.body, styles.none, { color: colors.ink2 }]}>Nothing from your library is saved on this phone.</Text>
      ) : (
        <Text style={[type.small, styles.none, styles.numbers, { color: colors.ink2 }]}>{`${counted(total.files, "file")}, ${formatBytes(total.bytes)}`}</Text>
      )}
    </View>
  );

  return (
    <Screen
      header={<Header title="By account" back={{ label: "Phone", onPress: () => (router.canGoBack() ? router.back() : router.replace("/settings")) }} />}
      floating={<ProblemNotice message={message} />}
    >
      <FlashList
        onScroll={(event) => under?.(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
        data={entries}
        keyExtractor={keyOf}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingBottom: tabSpace + NOTICE_SPACE }}
        renderItem={({ item }) => (
          <AccountRow
            entry={item}
            fill={colors.sunken}
            radius={shape.field}
            onPress={(anchor) => {
              rememberAnchor(anchor);
              setActing({ folder: item.folder, open: true });
            }}
          />
        )}
      />

      <Menu open={acting?.open ?? false} onClose={close}>
        {entry ? (
          <>
            <SheetHeading exact>{entry.folder}</SheetHeading>
            {entry.files > 0 ? (
              <SheetRow
                label="Open album"
                icon={AlbumIcon}
                onPress={choose(() => openAlbumFrom("settings", entry.folder))}
              />
            ) : null}
            {entry.backedUp.length > 0 ? (
              <SheetRow
                label={`Free up ${formatBytes(entry.backedUpBytes)}`}
                hint={`${counted(entry.backedUp.length, "download")} the PC also has`}
                icon={EraseIcon}
                onPress={choose(() => freeUp(entry))}
              />
            ) : null}
            {keptAccountOf(prefs.keep, entry.folder) ? (
              <SheetRow
                label="Stop keeping every file"
                hint={entry.kept.length > 0 ? `The ${formatBytes(entry.keptBytes)} kept here are removed.` : undefined}
                icon={EraseIcon}
                onPress={choose(() => keepAccount(entry.folder, null))}
              />
            ) : (
              <SheetRow
                label="Keep album on this phone…"
                icon={KeepIcon}
                onPress={choose(() => askKeep({ files: (listing && filesByAccount(listing).get(entry.folder)) ?? [], album: entry.folder, say }))}
              />
            )}
            {entry.only.length > 0 ? (
              <SheetRow
                danger
                label={`Delete ${counted(entry.only.length, "file")} only here`}
                hint="Not on the PC, so they can't be brought back."
                icon={BinIcon}
                onPress={choose(() => deleteOnly(entry))}
              />
            ) : null}
          </>
        ) : null}
      </Menu>
    </Screen>
  );
}

function AccountRow({ entry, fill, radius, onPress }: { entry: AccountOnPhone; fill: string; radius: number; onPress: (anchor: ViewInstance | null) => void }) {
  const colors = useColors();
  const row = useRef<ViewInstance>(null);
  const summary = onPhoneSummary(entry);
  return (
    <PressGround
      ground={colors.pressed}
      ref={row}
      accessibilityRole="button"
      accessibilityLabel={`${entry.folder}, ${summary}, ${formatBytes(entry.bytes)}`}
      onPress={() => onPress(row.current)}
      style={[styles.row, { backgroundColor: fill, borderRadius: radius }]}
    >
      <View style={styles.names}>
        <Text numberOfLines={1} style={[type.body, { color: colors.ink }]}>
          {entry.folder}
        </Text>
        <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {summary}
        </Text>
      </View>
      <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>{formatBytes(entry.bytes)}</Text>
      <ChevronIcon color={colors.ink3} size={14} />
    </PressGround>
  );
}

const styles = StyleSheet.create({
  head: { gap: space.section, paddingBottom: space.medium },
  inset: { marginHorizontal: space.screen },
  none: { paddingHorizontal: space.screen },
  row: { flexDirection: "row", alignItems: "center", gap: space.small, marginHorizontal: space.screen, marginBottom: 2, paddingHorizontal: space.medium, paddingVertical: 10 },
  names: { flex: 1, gap: 2 },
  numbers: { fontVariant: ["tabular-nums"] },
});
