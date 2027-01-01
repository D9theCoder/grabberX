import { AppRegistry, LogBox } from "react-native";
import "expo-router/entry";

// `npm run phone`: React Native's own bar of warnings lies over the tab bar. They are in Metro's log all the same.
if (process.env.EXPO_PUBLIC_NO_WARNING_BAR) LogBox.ignoreAllLogs();

// What Android's service and job run without the app's screens (ADR-41). The name is also in Saving.kt.
AppRegistry.registerHeadlessTask("GrabberxSaving", () => async (data?: { kind?: string }) =>
  data?.kind === "schedule" ? (await import("./state/away-schedule")).runSchedule() : (await import("./state/saving")).runSavingTask(data),
);
