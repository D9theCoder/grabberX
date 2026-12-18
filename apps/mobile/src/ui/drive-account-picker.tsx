import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import type { PhoneDrive } from "@grabberx/shared/lib/drive";
import { albumCards } from "../core/library";
import { Thumb } from "../gallery/thumb";
import { useLibrary } from "../state/library-context";
import { CheckboxMark } from "./checkbox";
import { PrimaryButton, SecondaryButton, TextButton } from "./controls";
import { Sheet } from "./overlays";
import { Text } from "./text";
import { space, type, useColors, useShape } from "./theme";

type Account = PhoneDrive["accounts"][number];

interface PickerProps {
  accounts: readonly Account[];
  disabled: boolean;
  onSave: (accounts: string[]) => void;
  onClose: () => void;
}

/** What the sheet holds besides the grid: its handle, title, count, buttons and the gaps between them. */
const AROUND_GRID = 230;

function Picker({ accounts, disabled, onSave, onClose }: PickerProps) {
  const colors = useColors();
  const screen = useWindowDimensions().height;
  const { listing } = useLibrary();
  const covers = useMemo(() => new Map(listing ? albumCards(listing).map((card) => [card.folder.toLowerCase(), card.cover]) : []), [listing]);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(accounts.filter((account) => account.selected).map((account) => account.folder)));
  const names = accounts.map((account) => account.folder);

  const toggle = (folder: string) => {
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });
  };

  return (
    <View style={styles.picker}>
      <View>
        <Text accessibilityRole="header" style={[type.label, { color: colors.ink }]}>
          Accounts to sync
        </Text>
        <View style={styles.bar}>
          <Text accessibilityLiveRegion="polite" style={[type.small, styles.count, { color: colors.ink2 }]}>
            {names.filter((name) => chosen.has(name)).length} of {names.length} chosen
          </Text>
          <TextButton label="Select all" onPress={() => setChosen(new Set(names))} />
          <TextButton label="Clear" onPress={() => setChosen(new Set())} />
        </View>
      </View>
      {/* Scrolls by itself, so Save stays in reach below it. */}
      <ScrollView nestedScrollEnabled style={{ maxHeight: Math.max(160, screen * 0.75 - AROUND_GRID) }} contentContainerStyle={styles.grid}>
        {accounts.map((account) => (
          <Tile key={account.folder} account={account} cover={covers.get(account.folder.toLowerCase())} checked={chosen.has(account.folder)} onPress={() => toggle(account.folder)} />
        ))}
      </ScrollView>
      <View style={styles.actions}>
        <SecondaryButton plain label="Cancel" style={styles.action} onPress={onClose} />
        <PrimaryButton
          label="Save"
          style={styles.action}
          disabled={disabled}
          onPress={() => {
            onSave(names.filter((name) => chosen.has(name)));
            onClose();
          }}
        />
      </View>
    </View>
  );
}

function Tile({ account, cover, checked, onPress }: { account: Account; cover?: Parameters<typeof Thumb>[0]["file"]; checked: boolean; onPress: () => void }) {
  const colors = useColors();
  const shape = useShape();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityLabel={account.folder} accessibilityState={{ checked }} onPress={onPress} style={styles.tile}>
      {({ pressed }) => (
        <>
          <View style={[styles.ring, { borderRadius: shape.cover + 4, borderColor: checked ? colors.accent : "transparent" }]}>
            <View style={[styles.cover, { borderRadius: shape.cover, backgroundColor: colors.fill }]}>{cover ? <Thumb file={cover} /> : null}</View>
          </View>
          <View style={styles.caption}>
            <View style={styles.names}>
              <Text numberOfLines={1} style={[type.small, { color: colors.ink }]}>
                {account.folder}
              </Text>
              <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
                {account.summary || "Not synced"}
              </Text>
            </View>
            <CheckboxMark checked={checked} pressed={pressed} />
          </View>
        </>
      )}
    </Pressable>
  );
}

/** Which accounts the PC syncs to Drive. Ticking only marks them; the PC is told, and starts uploading, on Save. */
export function DriveAccountPicker({ open, ...props }: PickerProps & { open: boolean }) {
  // A new draft each time it opens. Closing keeps the old one, so nothing changes while the sheet slides away.
  const [wasOpen, setWasOpen] = useState(open);
  const [opened, setOpened] = useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpened(opened + 1);
  }
  return (
    <Sheet open={open} onClose={props.onClose}>
      <Picker key={opened} {...props} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  picker: { paddingHorizontal: space.screen, gap: space.medium },
  bar: { flexDirection: "row", alignItems: "center", gap: space.medium },
  count: { flex: 1 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: space.medium, marginHorizontal: -space.tight },
  tile: { width: "33.333%", paddingHorizontal: space.tight, gap: space.tight },
  ring: { padding: 2, borderWidth: 2 },
  cover: { aspectRatio: 1, overflow: "hidden" },
  caption: { flexDirection: "row", alignItems: "center", gap: space.tight },
  names: { flex: 1 },
  actions: { flexDirection: "row", gap: space.small },
  action: { flex: 1 },
});
