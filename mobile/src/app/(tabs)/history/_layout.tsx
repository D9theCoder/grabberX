import { Stack } from "expo-router";
import { useColors } from "../../../ui/theme";

export const unstable_settings = { initialRouteName: "index" };

export default function HistoryStack() {
  const colors = useColors();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }} />;
}
