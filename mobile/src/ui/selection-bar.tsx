import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass } from "./glass";
import { useLook } from "./look";
import { space, type, useColors, useShape } from "./theme";

/** What lies at the bottom while items are chosen, in the tab bar's place. */
export function SelectionBar({ note, onLayout, children }: { note: string | null; onLayout: (event: LayoutChangeEvent) => void; children: ReactNode }) {
  const { glass } = useLook();
  const colors = useColors();
  const shape = useShape();
  const insets = useSafeAreaInsets();
  if (glass) {
    return (
      <View style={[styles.floating, { paddingBottom: insets.bottom + space.small }]} onLayout={onLayout} pointerEvents="box-none">
        {note ? (
          <Glass radius={shape.field}>
            <Text style={[type.small, styles.floatingNote, { color: colors.ink }]}>{note}</Text>
          </Glass>
        ) : null}
        {children}
      </View>
    );
  }
  return (
    <View style={[styles.bar, { backgroundColor: colors.paper, borderTopColor: colors.line, paddingBottom: insets.bottom + 4 }]} onLayout={onLayout}>
      {note ? <Text style={[type.small, styles.note, { color: colors.ink2 }]}>{note}</Text> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.tight },
  note: { textAlign: "center", paddingHorizontal: space.screen, paddingTop: space.tight },
  floating: { position: "absolute", left: space.medium, right: space.medium, bottom: 0, gap: space.small },
  floatingNote: { textAlign: "center", paddingHorizontal: space.screen, paddingVertical: space.small },
});
