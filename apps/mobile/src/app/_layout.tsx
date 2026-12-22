import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { KeepHost } from "../gallery/keep-sheet";
import { LibraryProvider, useLibrary } from "../state/library-context";
import { markShown } from "../state/app-lock";
import { usePhoneServices } from "../state/phone-services";
import { watchShares } from "../state/share";
import { AppLock } from "../ui/app-lock";
import { ConfirmHost } from "../ui/overlays";
import { FlightLayer } from "../ui/flight";
import { LookProvider } from "../ui/look";
import { PortalHost } from "../ui/portal";
import { useColors } from "../ui/theme";

// The launch screen stays until the app has something to show in its place; nothing of the unstyled window shows.
SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ duration: 220, fade: true });

/** If the first screen never reports in, the launch screen still must not stay for good. */
const SPLASH_LIMIT_MS = 8000;

export default function RootLayout() {
  useEffect(watchShares, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <LookProvider>
          <AppLock>
            <LibraryProvider>
              <PortalHost>
                <Screens />
                <KeepHost />
                <ConfirmHost />
              </PortalHost>
              <FlightLayer />
            </LibraryProvider>
          </AppLock>
        </LookProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Screens() {
  const { booting, session } = useLibrary();
  const colors = useColors();
  usePhoneServices();
  const [laidOut, setLaidOut] = useState(false);

  // Two frames after the first screen is in place, so the launch screen fades into pictures and not into a blank.
  useEffect(() => {
    if (booting || !laidOut) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => void SplashScreen.hideAsync().catch(() => {}).finally(markShown));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [booting, laidOut]);

  useEffect(() => {
    const timer = setTimeout(() => void SplashScreen.hideAsync().catch(() => {}).finally(markShown), SPLASH_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }} onLayout={() => setLaidOut(true)}>
      {booting ? (
        // Under the launch screen, and only seen if starting outlasts it.
        <View style={{ flex: 1, justifyContent: "center" }}>
          <ActivityIndicator accessibilityLabel="Opening grabberX" color={colors.accent} />
        </View>
      ) : (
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
      )}
    </View>
  );
}
