import { Pressable, StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import type { MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { LAST_SEEN, progressLines, runLine, STATUS_WORD } from "../core/runs";
import { atLeast, PIECE_GAP, rowCorners } from "../core/expressive";
import { ChevronIcon } from "../ui/icons";
import { Loading } from "../ui/loading";
import { useLook } from "../ui/look";
import { Morph } from "../ui/material";
import { ProgressRail } from "../ui/progress-rail";
import { MATERIAL_ROW_CORNER, MATERIAL_ROW_PRESSED, space, type, useColors, useShape } from "../ui/theme";
import { Text } from "../ui/text";

/** `still`: it is only what was last heard of the run, so nothing turns. */
export function Status({ state, detail, still = false }: { state: RunStatus; detail?: string | null; still?: boolean }) {
  const colors = useColors();
  const quiet = state === "queued" || state === "stopped" || state === "interrupted";
  const color = state === "failed" ? colors.danger : quiet ? colors.ink2 : colors.ink;
  return (
    <View style={styles.status}>
      {!still && (state === "running" || state === "stopping") ? <Loading size="small" /> : null}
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
      {lines.fraction !== null ? <ProgressRail fraction={lines.fraction} /> : null}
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
  const { material } = useLook();
  const spoken = { accessibilityRole: "button", accessibilityLabel: `${run.account}, ${STATUS_WORD[run.status]}` } as const;
  const content = (
    <>
      <View style={styles.body}>
        <View style={styles.top}>
          <Text numberOfLines={1} style={[type.body, styles.account, { color: colors.ink }]}>
            {run.account}
          </Text>
          <Status state={run.status} still={run.hold === LAST_SEEN} />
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
    </>
  );
  if (material) {
    // A piece of the list with a gap to the next, as in a group of settings.
    const rest = rowCorners(first ? 0 : 1, last ? (first ? 1 : 2) : 3, corners, MATERIAL_ROW_CORNER);
    return (
      <Morph {...spoken} rest={rest} pressed={atLeast(rest, MATERIAL_ROW_PRESSED)} fill={colors.sunken} ink={colors.ink} onPress={onPress} style={[styles.row, styles.piece, { minHeight: shape.row, paddingHorizontal: shape.rowPadding }, !first && styles.apart]}>
        {content}
      </Morph>
    );
  }
  return (
    <Pressable
      {...spoken}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { minHeight: shape.row, paddingHorizontal: shape.rowPadding },
        { backgroundColor: pressed ? colors.fill : colors.sunken, borderTopColor: first ? "transparent" : colors.line },
        first && { borderTopLeftRadius: corners, borderTopRightRadius: corners },
        last && { borderBottomLeftRadius: corners, borderBottomRightRadius: corners },
      ]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  word: { fontWeight: "500" },
  detail: { fontWeight: "400" },
  progress: { gap: 6, marginTop: space.tight },
  numbers: { fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingVertical: space.medium, borderTopWidth: StyleSheet.hairlineWidth },
  piece: { borderTopWidth: 0 },
  apart: { marginTop: PIECE_GAP },
  body: { flex: 1, gap: 2 },
  top: { flexDirection: "row", alignItems: "center", gap: space.medium },
  account: { flex: 1, fontWeight: "500" },
});
