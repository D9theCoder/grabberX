import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ViewProps } from "react-native";

interface Native {
  fileNames(uri: string): string[];
  /** Absent in a build from before it. */
  fileNamesAsync?(uri: string): Promise<string[]>;
  takeSharedText(): string | null;
  /** Absent in a build from before them. */
  transferFile?(id: string, url: string, fileUri: string, headers: Record<string, string>): Promise<number>;
  cancelTransfer?(id: string): void;
  forgetTransfer?(id: string): void;
  /** Absent in a build from before it. */
  folderBytes?(uris: string[]): Promise<number[]>;
  isPowerSaving(): boolean;
  /** Absent in a build from before them. */
  isCharging?(): boolean | null;
  isUnmetered?(): boolean | null;
  isOnline?(): boolean | null;
  dynamicColors(): Record<string, string> | null;
  /** Absent in a build from before native haptics. */
  haptic?(feel: string): void;
  /** Absent in a build from before it. */
  dropConnections?(): Promise<void>;
  /** Absent in a build from before it. */
  setTrustedPcs?(pins: string[]): boolean;
  addListener(event: "onShare", listener: (event: { text: string }) => void): { remove(): void };
  addListener(event: "onOnline", listener: (event: { online: boolean }) => void): { remove(): void };
  addListener(event: "onPowerSaving", listener: (event: { saving: boolean }) => void): { remove(): void };
}

// Absent anywhere but in the Android build.
const native = requireOptionalNativeModule<Native>("GrabberxSystem");

/** Material 3 Expressive's loading shape (ExpressiveViews.kt), in a colour from `processColor`. */
export const LoadingShapeView = native ? requireNativeView<ViewProps & { tone: number }>("GrabberxSystem", "LoadingShapeView") : null;
/** Its wavy progress line, `fraction` from 0 to 1. */
export const WaveProgressView = native ? requireNativeView<ViewProps & { tone: number; track: number; fraction: number }>("GrabberxSystem", "WaveProgressView") : null;

/** A screen that stays in the view tree while another covers it (KeptScreenView.kt): at opacity 0 nothing in it runs or draws. */
export const KeptScreenView = native ? requireNativeView<ViewProps>("GrabberxSystem", "KeptScreenView") : null;

/** The names in a folder, read natively and fast; null where the app's native code isn't there to do it. */
export function fileNames(uri: string): string[] | null {
  return native?.fileNames(uri) ?? null;
}

/** Same as `fileNames`, off the JS thread so startup can overlap folder listings with reading files. */
export async function fileNamesAsync(uri: string): Promise<string[] | null> {
  if (typeof native?.fileNamesAsync === "function") return native.fileNamesAsync(uri);
  return native?.fileNames(uri) ?? null;
}

/** What each folder holds, 0 for one that isn't there; null in a build that can't count them off the app's thread. */
export async function folderBytes(uris: string[]): Promise<number[] | null> {
  return (await native?.folderBytes?.(uris).catch(() => null)) ?? null;
}

let transfers = 0;

/**
 * Downloads into a file, going on from the bytes that are in it, and resolves with its size. Unlike expo-file-system's,
 * it runs as many side by side as it is asked for. Undefined in a build that can't.
 */
export const transferFile =
  typeof native?.transferFile === "function"
    ? async (url: string, fileUri: string, headers: Record<string, string>, signal: AbortSignal): Promise<number> => {
        if (signal.aborted) throw new Error("Stopped.");
        const id = String(++transfers);
        let cancelled = false;
        const cancel = () => {
          cancelled = true;
          native.cancelTransfer?.(id);
        };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          return await native.transferFile!(id, url, fileUri, headers);
        } finally {
          signal.removeEventListener("abort", cancel);
          if (cancelled) native.forgetTransfer?.(id);
        }
      }
    : undefined;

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

/** Whether the phone's network reaches the internet, as Android has checked; null where it can't be told. */
export function isOnline(): boolean | null {
  try {
    return native?.isOnline?.() ?? null;
  } catch {
    return null;
  }
}

/** Plays a native Android haptic pulse with distinct intensity ("soft" | "light" | "medium" | "firm"). Returns true if handled natively. */
export function nativeHaptic(feel: string): boolean {
  if (typeof native?.haptic !== "function") return false;
  try {
    native.haptic(feel);
    return true;
  } catch {
    return false;
  }
}

/** Tells when the internet comes or goes. Never called in a build from before it. Returns what stops listening. */
export function onOnline(listener: (online: boolean) => void): () => void {
  if (typeof native?.isOnline !== "function") return () => {};
  const subscription = native.addListener("onOnline", (event) => listener(event.online));
  return () => subscription.remove();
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

/** Closes the connections nothing is being read from, so the next request makes a new one. */
export async function dropConnections(): Promise<void> {
  await native?.dropConnections?.().catch(() => {});
}

/**
 * The pins of the PCs this phone may talk HTTPS to (ADR-18): an empty list trusts none. False where the app's native
 * code can't do it (Expo Go, or a build from before it), where the PC can't be reached over HTTPS.
 */
export function setTrustedPcs(pins: string[]): boolean {
  try {
    return native?.setTrustedPcs?.(pins) === true;
  } catch {
    return false;
  }
}
