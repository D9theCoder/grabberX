import { AppRegistry } from "react-native";
import "expo-router/entry";

// What Android's service and job run without the app's screens (ADR-41). The name is also in Saving.kt.
AppRegistry.registerHeadlessTask("GrabberxSaving", () => async (data?: { kind?: string }) => (await import("./state/saving")).runSavingTask(data));
