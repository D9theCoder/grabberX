import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import type { MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { progressLines, runLine, STATUS_WORD } from "../core/runs";
import { ChevronIcon } from "../ui/icons";
import { space, type, useColors, useShape } from "../ui/theme";
import { Text } from "../ui/text";

export function Status({ state, detail }: { state: RunStatus; detail?: string | null }) {
  const colors = useColors();
  const quiet = state === "queued" || state === "stopped" || state === "interrupted";
  const color = state === "failed" ? colors.danger : quiet ? colors.ink2 : colors.ink;
  return (
    <View style={styles.status}>
      {state === "running" || state === "stopping" ? <ActivityIndicator size={12} color={colors.accent} /> : null}
      <Text style={[type.small, styles.word, { color }]}>
        {STATUS_WORD[state]}
        {detail ? <Text style={[styles.detail, { color: colors.ink2 }]}> · {detail}</Text> : null}
      </Text>
    </View>
  );
}

export function Progress({ run }: { run: MobileRunSummary }) {
  const colors = useColors();
  const lines = progressLines(run);
  if (!lines) return null;
  return (
    <View style={styles.progress}>
      {lines.fraction !== null ? (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: Math.floor(lines.fraction * 100) }}
          style={[styles.rail, { backgroundColor: colors.line }]}
        >
          <View style={[styles.done, { width: `${lines.fraction * 100}%`, backgroundColor: colors.accent }]} />
        </View>
      ) : null}
      {lines.estimate ? <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>{lines.estimate}</Text> : null}
      {lines.details ? <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>{lines.details}</Text> : null}
    </View>
  );
}

/** A run as a row to tap: account and status, what and when, counts, and live progress while it runs. */
export function RunRow({
  run,
  now,
  first,
  last,
  onPress,
}: {
  run: MobileRunSummary;
  now: number;
  /** Rounds the corners the group of rows has. */
  first: boolean;
  last: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const { saved, skipped, failed } = run.counts;
  const corners = shape.group;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${run.account}, ${STATUS_WORD[run.status]}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { minHeight: shape.row, paddingHorizontal: shape.rowPadding },
        { backgroundColor: pressed ? colors.fill : colors.sunken, borderTopColor: first ? "transparent" : colors.line },
        first && { borderTopLeftRadius: corners, borderTopRightRadius: corners },
        last && { borderBottomLeftRadius: corners, borderBottomRightRadius: corners },
      ]}
    >
      <View style={styles.body}>
        <View style={styles.top}>
          <Text numberOfLines={1} style={[type.body, styles.account, { color: colors.ink }]}>
            {run.account}
          </Text>
          <Status state={run.status} />
        </View>
        <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
          {runLine(run, now)}
        </Text>
        {saved + skipped + failed > 0 ? (
          <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
            <Text style={[styles.strong, { color: colors.ink }]}>{formatCount(saved)}</Text> saved
            {skipped > 0 ? `   ${formatCount(skipped)} skipped` : ""}
            {failed > 0 ? <Text style={{ color: colors.danger }}>{`   ${formatCount(failed)} failed`}</Text> : null}
          </Text>
        ) : null}
        {isActiveStatus(run.status) ? <Progress run={run} /> : null}
      </View>
      <ChevronIcon color={colors.ink3} size={16} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  word: { fontWeight: "500" },
  detail: { fontWeight: "400" },
  progress: { gap: 6, marginTop: space.tight },
  rail: { height: 6, borderRadius: 3, overflow: "hidden" },
  done: { height: 6, borderRadius: 3 },
  numbers: { fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingVertical: space.medium, borderTopWidth: StyleSheet.hairlineWidth },
  body: { flex: 1, gap: 2 },
  top: { flexDirection: "row", alignItems: "center", gap: space.medium },
  account: { flex: 1, fontWeight: "500" },
});
