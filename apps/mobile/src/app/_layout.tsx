import { Stack } from "expo-router/js-stack";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { KeepHost } from "../gallery/keep-sheet";
import { OwnFilesHost } from "../gallery/own-files-sheet";
import { SetAccountHost } from "../gallery/set-account-sheet";
import { LibraryProvider, useLibrary } from "../state/library-context";
import { markShown } from "../state/app-lock";
import { usePhoneServices } from "../state/phone-services";
import { watchShares } from "../state/share";
import { AppLock } from "../ui/app-lock";
import { appleStack } from "../ui/apple-stack";
import { DetachedNotice } from "../ui/detached";
import { ConfirmHost } from "../ui/overlays";
import { FlightLayer } from "../ui/flight";
import { stackScreen } from "../ui/held-screens";
import { LookProvider } from "../ui/look";
import { PortalHost } from "../ui/portal";
import { TabVisibility } from "../ui/tab-space";
import { useColors } from "../ui/theme";
import { Loading } from "../ui/loading";

// The launch screen stays until the app has something to show in its place; nothing of the unstyled window shows.
SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ duration: DURATION.dialog, fade: true });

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
                <OwnFilesHost />
                <SetAccountHost />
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
  const options = useMemo(() => appleStack(colors.paper), [colors.paper]);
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
          <Loading label="Opening grabberX" />
        </View>
      ) : (
        <TabVisibility>
          <StatusBar style="auto" />
          <Stack screenOptions={options} screenLayout={stackScreen}>
            <Stack.Protected guard={session !== null}>
              <Stack.Screen name="(tabs)" />
              {/* Over the tabs and not in one of them, so that leaving Settings finds every tab as it was. */}
              <Stack.Screen name="similar" />
              <Stack.Screen name="(settings)/settings" />
              <Stack.Screen name="(settings)/settings/[section]" />
              <Stack.Screen name="(settings)/processed" />
              <Stack.Screen name="(settings)/phone-storage" />
              <Stack.Screen name="(settings)/offline-accounts" />
              <Stack.Screen name="(settings)/storage-kept" />
              <Stack.Screen name="(settings)/storage-when" />
              <Stack.Screen name="(settings)/pair-again" />
              <Stack.Screen name="(settings)/waiting" />
              <Stack.Screen name="(settings)/settings/account/[name]" />
              <Stack.Screen name="(settings)/settings/update-limits" />
            </Stack.Protected>
            <Stack.Protected guard={session === null}>
              <Stack.Screen name="pair" options={{ animation: "none" }} />
            </Stack.Protected>
          </Stack>
          <DetachedNotice />
        </TabVisibility>
      )}
    </View>
  );
}
