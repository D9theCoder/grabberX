import { use } from "react";
import { StyleSheet, Text as NativeText, TextInput as NativeTextInput } from "react-native";
import type { StyleProp, TextInputInstance, TextInputProps, TextProps, TextStyle } from "react-native";
import type { Ref } from "react";
import { materialText } from "../core/material-type";
import { LookContext } from "./look";

// A style made once, such as one from StyleSheet.create, is worked out once.
const made = new WeakMap<object, TextStyle>();

/** In Material 3 the phone's own face (Roboto) in Material's type roles (core/material-type.ts). */
function materialStyle(style: StyleProp<TextStyle>): TextStyle {
  if (style && typeof style === "object" && !Array.isArray(style)) {
    const known = made.get(style);
    if (known) return known;
    const worked = materialText(style as TextStyle) as TextStyle;
    made.set(style, worked);
    return worked;
  }
  return materialText(StyleSheet.flatten(style) ?? {}) as TextStyle;
}

// The PC draws its text in Inter; app.json builds the same font into the app.
export function Text({ style, ...props }: TextProps) {
  const material = use(LookContext).material;
  return <NativeText {...props} style={material ? materialStyle(style) : [styles.font, style]} />;
}

export function TextInput({ style, ...props }: TextInputProps & { ref?: Ref<TextInputInstance> }) {
  const material = use(LookContext).material;
  return <NativeTextInput {...props} style={material ? materialStyle(style) : [styles.font, style]} />;
}

const styles = StyleSheet.create({ font: { fontFamily: "Inter" } });
