import { Stack } from "expo-router/js-stack";
import { useMemo } from "react";
import { opensWithFlight } from "../../../gallery/use-album-flight";
import { appleStack, FADE_MOTION } from "../../../ui/apple-stack";
import { stackScreen } from "../../../ui/held-screens";
import { useColors } from "../../../ui/theme";

export const unstable_settings = { initialRouteName: "index" };

export default function LibraryStack() {
  const { paper } = useColors();
  const options = useMemo(() => appleStack(paper), [paper]);
  return (
    <Stack screenOptions={options} screenLayout={stackScreen}>
      <Stack.Screen name="index" />
      {/* An album a cover flies into fades in from its first frame; useAlbumFlight hands it to the slide once it is there. */}
      <Stack.Screen
        name="account/[name]"
        options={({ route }: { route: { params?: object } }) => {
          const name = (route.params as { name?: string } | undefined)?.name;
          return name && opensWithFlight(name) ? FADE_MOTION : {};
        }}
      />
      <Stack.Screen name="new" />
      <Stack.Screen name="quick-sort" />
      <Stack.Screen name="updates" />
      <Stack.Screen name="update-limits" />
      <Stack.Screen name="duplicates" />
    </Stack>
  );
}
