import { StyleSheet, View } from "react-native";
import type { PhoneDrive } from "@grabberx/shared/lib/drive";
import { formatCount } from "@grabberx/shared/lib/format";
import { TextButton } from "./controls";
import { ProgressRail } from "./progress-rail";
import { Text } from "./text";
import { space, TOUCH, type, useColors, useShape } from "./theme";

/**
 * What Drive sync is doing on the PC, as a run is shown: what, which file, how far, and the totals. It is read again
 * every few seconds, so each line keeps its place whether or not it has something to say.
 */
export function DriveSyncStatus({ drive, locked, onPause, onSync }: { drive: PhoneDrive; locked: boolean; onPause: (paused: boolean) => void; onSync: () => void }) {
  const colors = useColors();
  const { rowPadding } = useShape();
  // A PC from before this view only sends its two lines.
  const { sync, paused } = drive;
  const small = [type.small, styles.numbers, { color: colors.ink2 }];
  const counts = sync && drive.signedIn ? sync.counts : null;

  return (
    <View style={[styles.state, { paddingHorizontal: rowPadding }]}>
      <View style={styles.top}>
        <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[type.body, styles.headline, { color: sync?.failed ? colors.danger : colors.ink }]}>
          {sync?.headline ?? drive.headline}
        </Text>
        {drive.signedIn && paused !== undefined ? (
          <TextButton
            label={paused ? "Resume" : "Pause"}
            accessibilityLabel={paused ? "Resume Google Drive sync" : "Pause Google Drive sync"}
            disabled={locked}
            onPress={() => onPause(!paused)}
          />
        ) : null}
        {drive.signedIn ? <TextButton label="Sync" accessibilityLabel="Sync with Google Drive now" disabled={locked || paused === true} onPress={onSync} /> : null}
      </View>
      <Text numberOfLines={1} ellipsizeMode="middle" style={[small, styles.line]}>
        {(sync ? (sync.activity ?? sync.detail) : drive.detail) ?? drive.email ?? ""}
      </Text>
      <ProgressRail label="Files uploaded" fraction={sync?.progress?.fraction ?? null} />
      <Text numberOfLines={1} style={[small, styles.line]}>
        {sync?.progress ? `${formatCount(sync.progress.done)} of ${formatCount(sync.progress.total)} files · ${Math.floor(sync.progress.fraction * 100)}%` : ""}
      </Text>
      <Text numberOfLines={1} style={[small, styles.line]}>
        {counts ? (
          <>
            <Text style={[styles.strong, { color: colors.ink }]}>{formatCount(counts.onDrive)}</Text> on Drive{"   "}
            <Text style={[styles.strong, { color: colors.ink }]}>{formatCount(counts.waiting)}</Text> waiting{"   "}
            <Text style={[styles.strong, { color: colors.ink }]}>{formatCount(counts.driveOnly)}</Text> Drive-only
          </>
        ) : (
          ""
        )}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  state: { paddingVertical: 10, gap: 6 },
  top: { flexDirection: "row", alignItems: "center", gap: space.medium, minHeight: TOUCH - 8 },
  headline: { flex: 1, fontWeight: "500" },
  line: { minHeight: type.small.lineHeight },
  numbers: { fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
});
