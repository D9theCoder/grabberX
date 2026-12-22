import { Stack } from "expo-router/js-stack";
import { useMemo } from "react";
import { opensWithFlight } from "../../../gallery/use-album-flight";
import { appleStack, FADE_MOTION } from "../../../ui/apple-stack";
import { stackScreen } from "../../../ui/held-screens";
import { useColors } from "../../../ui/theme";

export const unstable_settings = { initialRouteName: "index" };

export default function OfflineStack() {
  const { paper } = useColors();
  const options = useMemo(() => appleStack(paper), [paper]);
  return (
    <Stack screenOptions={options} screenLayout={stackScreen}>
      <Stack.Screen name="index" />
      <Stack.Screen
        name="account/[name]"
        options={({ route }: { route: { params?: object } }) => {
          const name = (route.params as { name?: string } | undefined)?.name;
          return name && opensWithFlight(name) ? FADE_MOTION : {};
        }}
      />
    </Stack>
  );
}
