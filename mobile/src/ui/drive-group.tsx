import { Pressable, StyleSheet, View } from "react-native";
import { DRIVE_CACHE_MAX_MB, DRIVE_CACHE_MIN_MB } from "@grabberx/shared/lib/drive";
import type { DriveSettingsPatch, PhoneDrive } from "@grabberx/shared/lib/drive";
import { formatBytes } from "@grabberx/shared/lib/format";
import { CheckboxMark } from "./checkbox";
import { TextButton } from "./controls";
import { CommitRow, Disclosure, Group, Row, SwitchRow } from "./group";
import { Text } from "./text";
import { space, TOUCH, type, useColors, useShape } from "./theme";

/** Google Drive on the PC, set from the phone. Signing in stays on the PC. */
export function DriveGroup({
  drive,
  locked,
  status,
  onSave,
  onCacheLimit,
  onSync,
  onClearCache,
}: {
  drive: PhoneDrive;
  locked: boolean;
  status: { text: string; danger?: boolean } | null;
  onSave: (patch: DriveSettingsPatch) => void;
  onCacheLimit: (raw: string) => void;
  onSync: () => void;
  onClearCache: () => void;
}) {
  const chosen = drive.accounts.filter((account) => account.selected).map((account) => account.folder);
  const toggle = (folder: string, selected: boolean) =>
    onSave({ accounts: selected ? [...chosen, folder] : chosen.filter((name) => name !== folder) });

  return (
    <Group
      title="Google Drive"
      status={status}
      footer="Experimental. Only photos and videos are uploaded, and nothing is deleted. Sign in on the PC, in Settings → Drive."
    >
      <SwitchRow
        label="Sync selected accounts to Google Drive"
        value={drive.enabled}
        disabled={locked}
        onChange={(enabled) => onSave({ enabled })}
      />
      {drive.enabled ? <SyncState drive={drive} /> : null}
      {drive.enabled ? (
        <Disclosure label="Accounts to sync" summary={`${chosen.length} chosen`}>
          {drive.accounts.length === 0 ? <Row label="No accounts in the library yet." /> : null}
          {drive.accounts.map((account) => (
            <AccountRow
              key={account.folder}
              {...account}
              disabled={locked}
              onPress={() => toggle(account.folder, !account.selected)}
            />
          ))}
        </Disclosure>
      ) : null}
      {drive.enabled && drive.signedIn ? (
        <Row label="Sync now">
          <TextButton label="Sync" accessibilityLabel="Sync with Google Drive now" disabled={locked} onPress={onSync} />
        </Row>
      ) : null}
      {drive.enabled ? (
        <CommitRow
          label="Cache limit (MB)"
          hint={`${DRIVE_CACHE_MIN_MB}–${DRIVE_CACHE_MAX_MB.toLocaleString()} MB on the PC, for Drive-only files.`}
          keyboard="number-pad"
          value={String(drive.cacheLimitMB)}
          disabled={locked}
          onCommit={onCacheLimit}
        />
      ) : null}
      {drive.enabled ? (
        <Row label="Cached Drive files" hint={`Using ${formatBytes(drive.cacheBytes)} on the PC.`}>
          <TextButton
            label="Clear"
            accessibilityLabel="Clear the Drive cache on the PC"
            disabled={locked || drive.cacheBytes === 0}
            onPress={onClearCache}
          />
        </Row>
      ) : null}
    </Group>
  );
}

/** Changes while it is watched, so both lines keep their height whatever they say. */
function SyncState({ drive }: { drive: PhoneDrive }) {
  const colors = useColors();
  const { rowPadding } = useShape();
  return (
    <View accessibilityLiveRegion="polite" style={[styles.state, { paddingHorizontal: rowPadding }]}>
      <Text numberOfLines={2} style={[type.body, styles.headline, { color: colors.ink }]}>
        {drive.headline}
      </Text>
      <Text numberOfLines={2} style={[type.small, styles.detail, { color: colors.ink2 }]}>
        {drive.detail ?? drive.email ?? ""}
      </Text>
    </View>
  );
}

function AccountRow({
  folder,
  summary,
  selected,
  disabled,
  onPress,
}: {
  folder: string;
  summary: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const { rowPadding } = useShape();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={folder}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.account, { paddingHorizontal: rowPadding }]}
    >
      {({ pressed }) => (
        <>
          <View style={styles.names}>
            <Text numberOfLines={1} style={[type.body, { color: disabled ? colors.ink3 : colors.ink }]}>
              {folder}
            </Text>
            <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
              {summary || "Not synced"}
            </Text>
          </View>
          <CheckboxMark checked={selected} pressed={pressed} disabled={disabled} />
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  state: { paddingVertical: 10, gap: space.tight },
  headline: { minHeight: type.body.lineHeight * 2 },
  detail: { minHeight: type.small.lineHeight * 2 },
  account: { flexDirection: "row", alignItems: "center", gap: space.medium, minHeight: TOUCH, paddingVertical: 8 },
  names: { flex: 1 },
});
