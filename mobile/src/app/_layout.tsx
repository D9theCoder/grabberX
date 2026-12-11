import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LibraryProvider, useLibrary } from "../state/library-context";
import { ConfirmHost } from "../ui/overlays";
import { FlightLayer } from "../ui/flight";
import { LookProvider } from "../ui/look";
import { PortalHost } from "../ui/portal";
import { useColors } from "../ui/theme";

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <LookProvider>
          <LibraryProvider>
            <PortalHost>
              <Screens />
              <ConfirmHost />
            </PortalHost>
            <FlightLayer />
          </LibraryProvider>
        </LookProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Screens() {
  const { booting, session } = useLibrary();
  const colors = useColors();
  if (booting) return <View style={{ flex: 1, backgroundColor: colors.paper }} />;
  return (
    <>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}>
        <Stack.Protected guard={session !== null}>
          <Stack.Screen name="(tabs)" />
        </Stack.Protected>
        <Stack.Protected guard={session === null}>
          <Stack.Screen name="pair" options={{ animation: "none" }} />
        </Stack.Protected>
      </Stack>
    </>
  );
}
