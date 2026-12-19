import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import { formatBytes } from "@grabberx/shared/lib/format";
import { counted } from "../../../core/look";
import { isPhoneOnly, phoneCopyOf } from "../../../core/phone-files";
import { keptAccountOf } from "../../../core/keep";
import { accountsOnPhone, onPhoneSummary } from "../../../core/phone-storage";
import type { AccountOnPhone } from "../../../core/phone-storage";
import { deletePhoneFiles } from "../../../../modules/phone-downloads";
import { useLibrary } from "../../../state/library-context";
import { rememberAnchor } from "../../../ui/anchor";
import { NOTICE_SPACE, ProblemNotice, useMessage } from "../../../ui/bars";
import { Group, SwitchRow } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { ChevronIcon } from "../../../ui/icons";
import { AlbumIcon, BinIcon, EraseIcon, KeepIcon, ResumeIcon } from "../../../ui/menu-icons";
import { afterClosing, confirm, Menu, SheetHeading, SheetRow } from "../../../ui/overlays";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useHideTabs, useTabSpace } from "../../../ui/tab-space";
import { Text } from "../../../ui/text";
import { space, type, useColors, useShape } from "../../../ui/theme";

const NO_SYNC = () => () => {};
const NO_SNAPSHOT = () => null;

/** A row of the list: an account with something here, or one whose copies are kept off this phone. */
type Entry = AccountOnPhone & { leftOut: boolean };

const keyOf = (entry: Entry) => entry.folder;

/** Settings → Phone → On this phone: what each account keeps here, and a way to free it. */
export default function PhoneStorageScreen() {
  const { listing, sync, keep, prefs, setPhoneBadge, setOfflineLeftOut, keepAccount } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  useHideTabs(true);
  const { message, say } = useMessage(false);
  // Copies come and go while this is open, so the counts follow them.
  const snapshot = useSyncExternalStore(sync?.subscribe ?? NO_SYNC, sync?.snapshot ?? NO_SNAPSHOT);
  const keptState = useSyncExternalStore(keep?.subscribe ?? NO_SYNC, keep?.snapshot ?? NO_SNAPSHOT);
  const [acting, setActing] = useState<{ folder: string; open: boolean } | null>(null);

  const entries = useMemo<Entry[]>(() => {
    const leftOut = new Set(prefs.offlineLeftOut);
    const here = accountsOnPhone(listing?.files ?? [], {
      original: (file) => phoneCopyOf(file.id)?.size ?? null,
      isPhoneOnly: (file) => isPhoneOnly(file.id),
      copy: (file) => sync?.copyBytes(file) ?? null,
      kept: (file) => keep?.bytesOf(file) ?? null,
    }).map((account) => ({ ...account, leftOut: leftOut.has(account.folder) }));
    // An account kept off the phone stays listed with nothing here, so the choice can be undone.
    const listed = new Set(here.map((entry) => entry.folder));
    const kept: Entry[] = [...leftOut]
      .filter((folder) => !listed.has(folder))
      .sort((a, b) => a.localeCompare(b))
      .map((folder) => ({ folder, backedUp: [], backedUpBytes: 0, only: [], onlyBytes: 0, copies: [], copiesBytes: 0, kept: [], keptBytes: 0, files: 0, bytes: 0, leftOut: true }));
    return [...here, ...kept];
    // `snapshot` and `keptState` stand for the copies and kept files, which `sync` and `keep` read.
  }, [listing, sync, keep, snapshot, keptState, prefs.offlineLeftOut]);

  const total = entries.reduce((sum, entry) => ({ files: sum.files + entry.files, bytes: sum.bytes + entry.bytes }), { files: 0, bytes: 0 });
  const entry = acting ? entries.find((item) => item.folder === acting.folder) : undefined;
  const close = () => setActing((current) => (current ? { ...current, open: false } : null));
  const choose = afterClosing(close);

  async function deleteOriginals(account: Entry, files: Entry["backedUp"], said: string) {
    const pairs = files.map((file): [string, string] => [account.folder, file.id.slice(account.folder.length + 1)]);
    try {
      await deletePhoneFiles(pairs);
      say(said);
    } catch {
      say("Those files couldn't be removed from this phone. Try again.", true);
    }
  }

  function freeUp(account: Entry) {
    confirm({
      title: `Free up ${formatBytes(account.backedUpBytes)}?`,
      body: `${counted(account.backedUp.length, "file")} this phone downloaded for ${account.folder} ${account.backedUp.length === 1 ? "is" : "are"} removed from it. The PC keeps ${account.backedUp.length === 1 ? "its own" : "its own copies"}.`,
      action: "Free up",
      onConfirm: () => void deleteOriginals(account, account.backedUp, `Freed ${formatBytes(account.backedUpBytes)}`),
    });
  }

  function deleteOnly(account: Entry) {
    confirm({
      title: `Delete ${counted(account.only.length, "file")} for good?`,
      body: `Only this phone has ${account.only.length === 1 ? "this file" : "these files"} from ${account.folder}. Once deleted, ${account.only.length === 1 ? "it" : "they"} can't be brought back.`,
      action: "Delete",
      onConfirm: () => void deleteOriginals(account, account.only, `Deleted ${counted(account.only.length, "file")}`),
    });
  }

  function keepOff(account: Entry) {
    confirm({
      title: `Keep ${account.folder} off this phone?`,
      body: `Its ${formatBytes(account.copiesBytes)} of offline copies are removed, and no new ones are saved for it. Thumbnails stay, and the PC keeps everything.`,
      action: "Keep off",
      onConfirm: () => {
        setOfflineLeftOut(account.folder, true, account.copies);
        say(`Freed ${formatBytes(account.copiesBytes)}`);
      },
    });
  }

  const header = (
    <View style={[styles.head, { paddingTop: top }]}>
      <LargeTitle title="On this phone" subtitle={`${counted(total.files, "file")}, ${formatBytes(total.bytes)}`} />
      <Group footer="Tap an account to free up space on this phone or keep its offline copies off it.">
        <SwitchRow
          label="Mark photos kept on this phone"
          hint="A small phone shows on tiles whose file is saved here."
          value={prefs.phoneBadge}
          onChange={setPhoneBadge}
        />
      </Group>
      {entries.length === 0 ? (
        <Text style={[type.body, styles.none, { color: colors.ink2 }]}>Nothing from your library is saved on this phone.</Text>
      ) : null}
    </View>
  );

  return (
    <Screen
      header={<Header back={{ label: "Settings", onPress: () => (router.canGoBack() ? router.back() : router.replace("/settings")) }} />}
      floating={<ProblemNotice message={message} />}
    >
      <FlashList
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
                onPress={choose(() => router.push({ pathname: "/account/[name]", params: { name: entry.folder } }))}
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
            {entry.leftOut ? (
              <SheetRow
                label="Save offline copies again"
                icon={ResumeIcon}
                onPress={choose(() => {
                  setOfflineLeftOut(entry.folder, false, []);
                  say(`Offline copies of ${entry.folder} will be saved again`);
                })}
              />
            ) : (
              <SheetRow
                label={entry.copies.length > 0 ? `Remove offline copies, ${formatBytes(entry.copiesBytes)}` : "Keep offline copies off this phone"}
                hint="No new ones are saved for this account."
                icon={EraseIcon}
                onPress={choose(() => (entry.copies.length > 0 ? keepOff(entry) : setOfflineLeftOut(entry.folder, true, [])))}
              />
            )}
            {keptAccountOf(prefs.keep, entry.folder) ? (
              <SheetRow
                label="Stop keeping every file"
                hint={entry.kept.length > 0 ? `The ${formatBytes(entry.keptBytes)} kept whole here are removed.` : undefined}
                icon={EraseIcon}
                onPress={choose(() => keepAccount(entry.folder, null))}
              />
            ) : (
              <SheetRow
                label="Keep every file here"
                hint="Whole files, from the PC or Google Drive."
                icon={KeepIcon}
                onPress={choose(() => {
                  keepAccount(entry.folder, { media: "both", newest: null });
                  say(`Every file of ${entry.folder} will be kept here`);
                })}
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

function AccountRow({ entry, fill, radius, onPress }: { entry: Entry; fill: string; radius: number; onPress: (anchor: ViewInstance | null) => void }) {
  const colors = useColors();
  const row = useRef<ViewInstance>(null);
  const summary = onPhoneSummary(entry);
  return (
    <Pressable
      ref={row}
      accessibilityRole="button"
      accessibilityLabel={`${entry.folder}, ${summary || "nothing saved"}, ${formatBytes(entry.bytes)}`}
      onPress={() => onPress(row.current)}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.fill : fill, borderRadius: radius }]}
    >
      <View style={styles.names}>
        <Text numberOfLines={1} style={[type.body, { color: colors.ink }]}>
          {entry.folder}
        </Text>
        <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {summary || "Nothing saved here"}
        </Text>
        {entry.leftOut ? (
          <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
            Offline copies kept off this phone
          </Text>
        ) : null}
      </View>
      <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>{formatBytes(entry.bytes)}</Text>
      <ChevronIcon color={colors.ink3} size={14} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { gap: space.section, paddingBottom: space.medium },
  none: { paddingHorizontal: space.screen },
  row: { flexDirection: "row", alignItems: "center", gap: space.small, marginHorizontal: space.screen, marginBottom: 2, paddingHorizontal: space.medium, paddingVertical: 10 },
  names: { flex: 1, gap: 2 },
  numbers: { fontVariant: ["tabular-nums"] },
});
