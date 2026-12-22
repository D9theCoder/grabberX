import { Stack } from "expo-router/js-stack";
import { useMemo } from "react";
import { appleStack } from "./apple-stack";
import { stackScreen } from "./held-screens";
import { useColors } from "./theme";

/** The screens of one tab, pushed and popped as the Library's are. */
export function TabStack() {
  const { paper } = useColors();
  const options = useMemo(() => appleStack(paper), [paper]);
  return <Stack screenOptions={options} screenLayout={stackScreen} />;
}
