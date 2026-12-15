"use client";

import { useEffect, useState } from "react";
import { formatRelative } from "@grabberx/shared/lib/format";

/** The desktop updater, as the shell reports it. */
export type UpdateState =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "current"; checkedAt: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | { state: "error"; message: string; checkedAt: string }
  | { state: "unavailable" };

/** What the Electron preload exposes. Absent when the app runs in a normal browser. */
export interface GrabberXShell {
  pickFolder(defaultPath?: string): Promise<string | null>;
  openLogs(): Promise<void>;
  /** Moves one media file to the Recycle Bin. False when the shell refused or the move failed. */
  trashItem(path: string): Promise<boolean>;
  /** Opens Explorer with the file selected. Older desktop builds lack it. */
  showItem?(path: string): Promise<boolean>;
  /** Opens the file in its default Windows app. */
  openItem?(path: string): Promise<boolean>;
  /** Keeps the window background in step with the page theme. */
  setTheme?(theme: "light" | "dark"): Promise<void>;
  /** Whether Windows starts grabberX at sign-in; null when it can't (a run from source). */
  startsWithWindows?(): Promise<boolean | null>;
  /** Returns what Windows says afterwards. */
  setStartWithWindows?(on: boolean): Promise<boolean | null>;
  /** The refresh rate of the screen the window is on. */
  getScreenRate?(): Promise<number | null>;
  /** Told when the window reaches a screen with another rate. Returns the function that stops listening. */
  onScreenRate?(listener: (rate: number) => void): () => void;
  getUpdateState?(): Promise<UpdateState | null>;
  /** Starts a check unless one is already running or an update is downloading or waiting. */
  checkForUpdate?(): Promise<UpdateState | null>;
  /** Quits and installs a downloaded update; false when the user kept their runs going. */
  installUpdate?(): Promise<boolean>;
  /** Returns the function that stops listening. */
  onUpdateState?(listener: (state: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    /** The preload's global keeps its original name so the packaged shell and the page stay in step. */
    gatherShell?: GrabberXShell;
  }
}

/** Read after mount so the server render and the first client render agree. */
export function useShell(): GrabberXShell | undefined {
  const [shell, setShell] = useState<GrabberXShell | undefined>(undefined);
  useEffect(() => setShell(window.gatherShell), []);
  return shell;
}

/** The line under "Check for updates" in Settings → About. */
export function updateCopy(state: UpdateState, now: Date): { tone: "info" | "danger"; text: string } {
  const info = (text: string) => ({ tone: "info" as const, text });
  switch (state.state) {
    case "checking":
      return info("Checking for updates…");
    case "current":
      return info(`grabberX is up to date. Checked ${formatRelative(state.checkedAt, now)}.`);
    case "downloading":
      return info(`Downloading grabberX ${state.version} · ${state.percent}%`);
    case "ready":
      return info(`grabberX ${state.version} is ready to install.`);
    case "error":
      return { tone: "danger", text: `Couldn't check for updates: ${state.message}` };
    case "unavailable":
      return info("Updates work only in the installed app.");
    default:
      return info("Updates install by themselves while in the tray.");
  }
}
