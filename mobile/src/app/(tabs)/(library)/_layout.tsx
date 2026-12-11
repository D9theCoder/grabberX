import { Stack } from "expo-router/js-stack";
import { useMemo } from "react";
import { appleStack } from "../../../ui/apple-stack";
import { useColors } from "../../../ui/theme";

export const unstable_settings = { initialRouteName: "index" };

export default function LibraryStack() {
  const { paper } = useColors();
  const options = useMemo(() => appleStack(paper), [paper]);
  return (
    <Stack screenOptions={options}>
      <Stack.Screen name="index" />
      <Stack.Screen name="account/[name]" />
      <Stack.Screen name="settings" />
    </Stack>
  );
}
