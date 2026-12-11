import { StyleSheet, Text as NativeText, TextInput as NativeTextInput } from "react-native";
import type { TextInputInstance, TextInputProps, TextProps } from "react-native";
import type { Ref } from "react";

// The PC draws its text in Inter; app.json builds the same font into the app.
export function Text({ style, ...props }: TextProps) {
  return <NativeText {...props} style={[styles.font, style]} />;
}

export function TextInput({ style, ...props }: TextInputProps & { ref?: Ref<TextInputInstance> }) {
  return <NativeTextInput {...props} style={[styles.font, style]} />;
}

const styles = StyleSheet.create({ font: { fontFamily: "Inter" } });
