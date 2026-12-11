import { StyleSheet, View } from "react-native";
import { useLibrary } from "../state/library-context";
import { Notice } from "./controls";
import { Glass } from "./glass";
import { useLook } from "./look";
import { useTabSpace } from "./tab-space";
import { radius, type, useColors, useShape } from "./theme";
import { Text } from "./text";

export const OFFLINE_OFF_TEXT = "Phone access to the library is off. In grabberX on the PC, open Settings, then Offline, and turn on \"Allow offline sync on paired phones\".";

/** Room a list leaves at its end, so the notice never hides the last row for good. */
export const NOTICE_SPACE = 80;

/**
 * What is wrong with the connection, or `message` while there is one to show. It sits above the tab bar, or above
 * whatever covers the bottom `above` pixels instead.
 */
export function ProblemNotice({ message, above }: { message?: { text: string; danger?: boolean } | null; above?: number }) {
  const { problem, refreshing, refresh } = useLibrary();
  const { glass } = useLook();
  const colors = useColors();
  const shape = useShape();
  const tabs = useTabSpace();
  const text = !problem
    ? null
    : problem.kind === "unreachable"
      ? "Can't reach your PC"
      : problem.kind === "disabled"
        ? OFFLINE_OFF_TEXT
        : problem.message;
  if (!message && text === null) return null;
  const content = message ? (
    <Text accessibilityRole="alert" style={[type.small, styles.message, { color: message.danger ? colors.danger : colors.ink }]}>
      {message.text}
    </Text>
  ) : (
    <Notice bare={glass} text={text!} action={refreshing ? "Trying…" : "Try again"} onAction={() => void refresh()} />
  );
  // It floats because it arrives on its own, and nothing on the screen may move when it does.
  const place = [styles.float, { bottom: (above ?? tabs) + 12 }];
  if (glass) {
    return (
      <Glass surface radius={shape.field} style={place}>
        {content}
      </Glass>
    );
  }
  return <View style={[place, styles.boxed, { backgroundColor: colors.sunken, borderColor: colors.line }]}>{content}</View>;
}

const styles = StyleSheet.create({
  float: { position: "absolute", left: 16, right: 16 },
  boxed: { borderRadius: radius.medium, borderWidth: StyleSheet.hairlineWidth, elevation: 4 },
  message: { paddingHorizontal: 14, paddingVertical: 14 },
});
