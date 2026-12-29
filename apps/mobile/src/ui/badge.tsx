/** The words on a badge, in every look the same size, so they stay in the middle of a mark whose height is set. */
import { use } from "react";
import { StyleSheet, Text as NativeText } from "react-native";
import type { StyleProp, TextStyle } from "react-native";
import { LookContext } from "./look";

/**
 * Not `Text`: Material's type roles made these words larger than the mark around them. Android also adds room over a
 * font's capitals (`includeFontPadding`), which pushed them down.
 */
export function BadgeWord({ children, fixed = false, style }: { children: string | number; /** On an icon, which doesn't grow with the text either. */ fixed?: boolean; style?: StyleProp<TextStyle> }) {
  const material = use(LookContext).material;
  return (
    <NativeText numberOfLines={1} maxFontSizeMultiplier={fixed ? 1 : 1.15} style={[styles.word, material ? null : styles.inter, style]}>
      {children}
    </NativeText>
  );
}

const styles = StyleSheet.create({
  word: { fontSize: 11, lineHeight: 14, fontWeight: "600", includeFontPadding: false, textAlignVertical: "center", fontVariant: ["tabular-nums"] },
  inter: { fontFamily: "Inter" },
});
