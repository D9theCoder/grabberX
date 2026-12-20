import { requireOptionalNativeModule } from "expo";

/** The choices kept natively, so the download check and the widget can read them with the app closed. */
export interface ServiceChoices {
  /** Which ended downloads make a notification. */
  notify: "off" | "failed" | "all";
  lock: "on" | "off";
  /** Seconds away before the lock comes back; "0" is right away. */
  lockAfter: string;
  widgetMode: "random" | "latest";
  /** The account the widget draws from; empty is every account. */
  widgetAccount: string;
}

export type LockStatus = "ready" | "none" | "unavailable";

/** "ok", "cancelled", or "error:" and Android's reason. */
export type AuthResult = "ok" | "cancelled" | `error:${string}`;

interface Native {
  choices(): Record<string, string>;
  setChoice(key: string, value: string): boolean;
  setSession(baseUrl: string | null, token: string | null): void | Promise<void>;
  checkSoon(seconds: number): void;
  lockStatus(): LockStatus;
  authenticate(title: string): Promise<AuthResult>;
  hideInRecents(hidden: boolean): Promise<void>;
  setWidgetData(json: string): Promise<void>;
  widgetCount(): number;
  addWidget(): boolean;
  /** Milliseconds since the phone started, sleep included; setting the clock doesn't change it. */
  elapsedRealtime?(): number;
}

// Absent anywhere but in the Android build, and in an app built before this module.
const native = requireOptionalNativeModule<Native>("GrabberxServices");

export const DEFAULT_CHOICES: ServiceChoices = {
  notify: "off",
  lock: "off",
  lockAfter: "0",
  widgetMode: "random",
  widgetAccount: "",
};

/** Whether this build has the notifications, the lock and the widget at all. */
export const servicesAvailable = native !== null;

export function readChoices(): ServiceChoices {
  if (!native) return DEFAULT_CHOICES;
  try {
    const raw = native.choices();
    return {
      notify: raw.notify === "failed" || raw.notify === "all" ? raw.notify : "off",
      lock: raw.lock === "on" ? "on" : "off",
      lockAfter: raw.lockAfter ?? "0",
      widgetMode: raw.widgetMode === "latest" ? "latest" : "random",
      widgetAccount: raw.widgetAccount ?? "",
    };
  } catch {
    return DEFAULT_CHOICES;
  }
}

export function setChoice<K extends keyof ServiceChoices>(key: K, value: ServiceChoices[K]): boolean {
  return native?.setChoice(key, value) ?? false;
}

/** Hands the PC session to the background check; null forgets it. Safe to call on every start. */
export function setServiceSession(session: { baseUrl: string; token: string } | null): void {
  void Promise.resolve(native?.setSession(session?.baseUrl ?? null, session?.token ?? null)).catch(() => undefined);
}

/** One extra look at the PC's downloads in about `seconds`. */
export function checkDownloadsSoon(seconds: number): void {
  native?.checkSoon(Math.max(0, Math.round(seconds)));
}

export function lockStatus(): LockStatus {
  return native?.lockStatus() ?? "unavailable";
}

export async function authenticate(title: string): Promise<AuthResult> {
  if (!native) return "error:unavailable";
  return native.authenticate(title);
}

export function hideInRecents(hidden: boolean): void {
  void native?.hideInRecents(hidden).catch(() => undefined);
}

export interface WidgetItem {
  /** A file:// URI of a copy or thumbnail kept on the phone. */
  local: string | null;
  /** The PC's thumbnail URL, for when nothing is kept on the phone. */
  remote: string | null;
  account: string;
}

export interface WidgetData {
  mode: "random" | "latest";
  /** Shown under a random photo: the account, or "Latest downloads". */
  title: string;
  items: WidgetItem[];
}

export async function setWidgetData(data: WidgetData): Promise<void> {
  await native?.setWidgetData(JSON.stringify(data));
}

export function widgetCount(): number {
  return native?.widgetCount() ?? 0;
}

/** Asks the launcher to place the widget; false when the person has to add it from the home screen. */
export function addWidget(): boolean {
  return native?.addWidget() ?? false;
}

/**
 * A clock for how long the app was away: Android's time since the phone started, which counts sleep and which setting
 * the clock doesn't change. Null in a build without it.
 */
export function elapsedRealtime(): number | null {
  try {
    const value = native?.elapsedRealtime?.();
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}
