import { formatBytes, formatCount } from "@/lib/format";
import type { OfflineEngineStatus, OfflinePause } from "@/lib/offline";

export type SyncPhase = "idle" | "syncing" | "waiting" | "paused" | "disabled" | "revoked";
export type SyncWaiting = "network" | "pc" | "storage" | "preparing" | "error" | "battery";

/** Everything a screen shows about a phone's sync. A new object is made for every change. */
export interface OfflineSyncSnapshot {
  phase: SyncPhase;
  /** Why nothing is moving right now, when something is meant to be. */
  waiting: SyncWaiting | null;
  /** Short diagnostic detail when a request or local storage operation failed. */
  errorDetail: string | null;
  /** What the PC says it is not doing, when it is not doing it. */
  pcPaused: OfflinePause | null;
  etaSeconds: number | null;
  /** False when the PC has no video converter, so its videos cannot be prepared. */
  ffmpeg: boolean;
  thumbs: { done: number; total: number };
  copies: {
    /** Copies saved on this phone, and their size. */
    done: number;
    bytes: number;
    /** Copies the PC plans for this phone, minus those it cannot make. */
    planned: number;
    /** Copies the PC has not finished making. */
    pending: number;
    /** Copies that cannot be made. */
    failed: number;
    budgetBytes: number;
  };
  /** Android is downloading copies with the screen off. */
  background: boolean;
  lastSyncedAt: number | null;
}

export function formatEta(seconds: number | null): string | null {
  if (seconds === null || seconds <= 0) return null;
  if (seconds < 90) return "about a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `about ${minutes} min`;
  const hours = Math.round(seconds / 3600);
  return `about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** One plain sentence about what the PC is doing for the phones, and whether anything needs attention. */
export function describeOfflineStatus(status: OfflineEngineStatus): { headline: string; detail: string | null } {
  const { totals, estimate } = status;
  if (!status.enabled) return { headline: "Offline sync is off.", detail: null };
  if (totals.planned === 0) return { headline: "No files match these settings yet.", detail: null };
  const skipped = totals.failed > 0 ? ` ${formatCount(totals.failed)} could not be converted and are skipped.` : "";
  const done = `${formatCount(totals.ready)} of ${formatCount(totals.planned - totals.failed)} files ready (${formatBytes(totals.readyBytes)})`;
  if (totals.pending === 0) {
    const over = estimate.overBudget ? " The phone keeps the newest files that fit its storage limit." : "";
    return { headline: `All ${formatCount(totals.ready)} files are ready (${formatBytes(totals.readyBytes)}).${over}${skipped}`, detail: null };
  }
  const eta = formatEta(status.etaSeconds);
  if (status.paused === "all") return { headline: `${done}.`, detail: "Preparing is paused." };
  if (status.paused === "images") return { headline: `${done}.`, detail: "Picture preparing is paused." };
  if (status.paused === "videos") return { headline: `${done}.`, detail: "Video converting is paused." };
  if (status.paused === "download") {
    return { headline: `${done}.`, detail: "Preparing videos is paused while a download runs, and carries on afterwards." };
  }
  if (status.paused === "battery") {
    return { headline: `${done}.`, detail: "Paused while this PC is on battery. It carries on when plugged in." };
  }
  return { headline: `${done}.`, detail: eta ? `Preparing the rest, ${eta} to go.` : "Preparing the rest." };
}

/** The sentence a phone shows about its own sync, and a second line when there is something to explain. */
export function describePhoneSync(sync: OfflineSyncSnapshot): { headline: string; detail: string | null } {
  const { copies, thumbs } = sync;
  const left = copies.pending;
  switch (sync.phase) {
    case "revoked":
      return { headline: "This phone was removed from grabberX. Offline data was cleared.", detail: null };
    case "disabled":
      return { headline: "Turned off in PC Settings → Offline.", detail: null };
    case "paused":
      return { headline: "Sync is paused.", detail: "Nothing is downloaded until you resume." };
    case "waiting":
      switch (sync.waiting) {
        case "network":
          return { headline: "Waiting for a connection.", detail: "It carries on by itself when the phone is online." };
        case "pc":
          return { headline: "Can't reach your PC.", detail: "It keeps trying, and carries on once the PC is on and reachable." };
        case "storage":
          return { headline: "This phone is out of storage.", detail: "Free some space and it carries on by itself." };
        case "battery":
          return { headline: "Waiting for Battery Saver to be off.", detail: "It carries on by itself afterwards." };
        case "error":
          return {
            headline: "Offline sync ran into a problem on this phone.",
            detail: sync.errorDetail ?? "It will try again shortly.",
          };
        case "preparing": {
          const eta = formatEta(sync.etaSeconds);
          const why =
            sync.pcPaused === "all"
              ? "Preparing is paused on the PC."
              : sync.pcPaused === "images"
              ? "Picture preparing is paused on the PC."
              : sync.pcPaused === "videos"
              ? "Video converting is paused on the PC."
              : sync.pcPaused === "battery"
                ? "The PC is on battery, so it is paused."
                : sync.pcPaused === "download"
                ? "The PC is busy downloading and will carry on after."
                : eta
                  ? `About ${eta.replace(/^about /, "")} to go.`
                  : null;
          return { headline: `Waiting for the PC to prepare ${formatCount(left)} more ${left === 1 ? "copy" : "copies"}.`, detail: why };
        }
        default:
          return { headline: "Waiting.", detail: null };
      }
    case "syncing":
      // Copies the PC has finished that this phone has not saved yet.
      if (copies.planned - copies.done - left > 0) {
        return {
          headline: `Saving offline copies, ${formatCount(copies.done)} of ${formatCount(copies.planned)}.`,
          detail: "You can keep browsing while this runs.",
        };
      }
      return {
        headline: thumbs.total > 0 ? `Saving thumbnails, ${formatCount(thumbs.done)} of ${formatCount(thumbs.total)}.` : "Checking the library.",
        detail: "You can keep browsing while this runs.",
      };
    default:
      if (copies.planned === 0) {
        return { headline: thumbs.total > 0 ? "Thumbnails are saved." : "Nothing to save yet.", detail: null };
      }
      return { headline: `All ${formatCount(copies.done)} offline copies are saved (${formatBytes(copies.bytes)}).`, detail: null };
  }
}
