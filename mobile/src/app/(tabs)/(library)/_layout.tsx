import { Stack } from "expo-router";
import { useColors } from "../../../ui/theme";

export const unstable_settings = { initialRouteName: "index" };

export default function LibraryStack() {
  const colors = useColors();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}>
      <Stack.Screen name="index" />
      {/* Only a fade, so the cover flying between the two screens has still places to fly from and to. */}
      <Stack.Screen name="account/[name]" options={{ animation: "fade", animationDuration: 250 }} />
    </Stack>
  );
}
