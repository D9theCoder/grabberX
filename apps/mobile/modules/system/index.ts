import { requireOptionalNativeModule } from "expo";

interface Native {
  fileNames(uri: string): string[];
  takeSharedText(): string | null;
  isPowerSaving(): boolean;
  /** Absent in a build from before them. */
  isCharging?(): boolean | null;
  isUnmetered?(): boolean | null;
  dynamicColors(): Record<string, string> | null;
  addListener(event: "onShare", listener: (event: { text: string }) => void): { remove(): void };
  addListener(event: "onPowerSaving", listener: (event: { saving: boolean }) => void): { remove(): void };
}

// Absent anywhere but in the Android build.
const native = requireOptionalNativeModule<Native>("GrabberxSystem");

/** The names in a folder, read natively and fast; null where the app's native code isn't there to do it. */
export function fileNames(uri: string): string[] | null {
  return native?.fileNames(uri) ?? null;
}

/** The text another app shared to start this one, once. */
export function takeSharedText(): string | null {
  return native?.takeSharedText() ?? null;
}

/** Text shared while the app is already open. Returns what stops listening. */
export function onSharedText(listener: (text: string) => void): () => void {
  const subscription = native?.addListener("onShare", (event) => listener(event.text));
  return () => subscription?.remove();
}

/** Android's Battery Saver. */
export function isPowerSaving(): boolean {
  return native?.isPowerSaving() ?? false;
}

/** Whether the phone is on a charger; null where the app's native code can't say. */
export function isCharging(): boolean | null {
  try {
    return native?.isCharging?.() ?? null;
  } catch {
    return null;
  }
}

/** Whether the network costs nothing by the megabyte (Wi-Fi, mostly); null where it can't be told. */
export function isUnmetered(): boolean | null {
  try {
    return native?.isUnmetered?.() ?? null;
  } catch {
    return null;
  }
}

export function onPowerSaving(listener: (saving: boolean) => void): () => void {
  const subscription = native?.addListener("onPowerSaving", (event) => listener(event.saving));
  return () => subscription?.remove();
}

/** Android 12's palettes made from the wallpaper (`accent1_600` to `#rrggbb`); null on older phones and off Android. */
export function dynamicColors(): Record<string, string> | null {
  try {
    return native?.dynamicColors?.() ?? null;
  } catch {
    // An app built before the function was added.
    return null;
  }
}
