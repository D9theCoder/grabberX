import { formatBytes, formatCount } from "./format";
import type { OfflineEngineStatus, OfflinePause } from "./offline";

type SyncPhase = "idle" | "syncing" | "waiting" | "paused" | "disabled" | "revoked";
type SyncWaiting = "network" | "pc" | "storage" | "preparing" | "error" | "battery" | "charging" | "unmetered";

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
  /** The file being saved now, by name, when there is one. */
  current?: string | null;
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

const PREPARING_PAUSED: Record<OfflinePause, string> = {
  all: "Preparing is paused.",
  images: "Picture preparing is paused.",
  videos: "Video converting is paused.",
  download: "Preparing videos is paused while a download runs, and carries on afterwards.",
  battery: "Paused while this PC is on battery. It carries on when plugged in.",
};

/** One plain sentence about what the PC is doing for the phones, and whether anything needs attention. */
export function describeOfflineStatus(status: OfflineEngineStatus): { headline: string; detail: string | null } {
  const { totals, estimate } = status;
  if (!status.enabled) return { headline: "Offline sync is off.", detail: null };
  if (totals.planned === 0) return { headline: "No files match these settings yet.", detail: null };
  const readyBytes = formatBytes(totals.readyBytes);
  if (totals.pending === 0) {
    const over = estimate.overBudget ? " The phone keeps the newest files that fit its storage limit." : "";
    const skipped = totals.failed > 0 ? ` ${formatCount(totals.failed)} could not be converted and are skipped.` : "";
    return { headline: `All ${formatCount(totals.ready)} files are ready (${readyBytes}).${over}${skipped}`, detail: null };
  }
  const made = `${formatCount(totals.ready)} of ${formatCount(totals.planned - totals.failed)}`;
  const headline = `${made} files ready (${readyBytes}).`;
  if (status.paused) return { headline, detail: PREPARING_PAUSED[status.paused] };
  const eta = formatEta(status.etaSeconds);
  return { headline, detail: eta ? `Preparing the rest, ${eta} to go.` : "Preparing the rest." };
}

const WAITING: Record<Exclude<SyncWaiting, "preparing" | "error">, [headline: string, detail: string]> = {
  network: ["Waiting for a connection.", "It carries on by itself when the phone is online."],
  pc: ["Can't reach your PC.", "It keeps trying, and carries on once the PC is on and reachable."],
  storage: ["This phone is out of storage.", "Free some space and it carries on by itself."],
  battery: ["Waiting for Battery Saver to be off.", "It carries on by itself afterwards."],
  charging: ["Waiting for a charger.", "Saving is set to happen only while this phone charges."],
  unmetered: ["Waiting for Wi-Fi.", "Saving is set to wait for a network that isn't metered."],
};

const PC_PAUSED: Record<OfflinePause, string> = {
  all: "Preparing is paused on the PC.",
  images: "Picture preparing is paused on the PC.",
  videos: "Video converting is paused on the PC.",
  battery: "The PC is on battery, so it is paused.",
  download: "The PC is busy downloading and will carry on after.",
};

/** The sentence a phone shows about its own sync, and a second line when there is something to explain. */
export function describePhoneSync(sync: OfflineSyncSnapshot): { headline: string; detail: string | null } {
  const { copies, thumbs, waiting } = sync;
  const say = (headline: string, detail: string | null = null) => ({ headline, detail });
  const left = copies.pending;
  switch (sync.phase) {
    case "revoked":
      return say("This phone was removed from grabberX. Offline data was cleared.");
    case "disabled":
      return say("Offline copies are off on the PC.", "Browsing, the Google Drive cache and smooth motion work as usual.");
    case "paused":
      return say("Sync is paused.", "Nothing is downloaded until you resume.");
    case "waiting": {
      if (waiting === null) return say("Waiting.");
      if (waiting === "error") {
        return say("Offline sync ran into a problem on this phone.", sync.errorDetail ?? "It will try again shortly.");
      }
      if (waiting !== "preparing") return say(...WAITING[waiting]);
      const eta = formatEta(sync.etaSeconds);
      const toGo = eta ? `About ${eta.replace(/^about /, "")} to go.` : null;
      const headline = `Waiting for the PC to prepare ${formatCount(left)} more ${left === 1 ? "copy" : "copies"}.`;
      return say(headline, sync.pcPaused ? PC_PAUSED[sync.pcPaused] : toGo);
    }
    case "syncing": {
      const keepBrowsing = "You can keep browsing while this runs.";
      // Copies the PC has finished that this phone has not saved yet.
      if (copies.planned - copies.done - left > 0) {
        const saved = `${formatCount(copies.done)} of ${formatCount(copies.planned)}`;
        return say(`Saving offline copies, ${saved}.`, keepBrowsing);
      }
      const fetched = `${formatCount(thumbs.done)} of ${formatCount(thumbs.total)}`;
      return say(thumbs.total > 0 ? `Saving thumbnails, ${fetched}.` : "Checking the library.", keepBrowsing);
    }
    default:
      if (copies.planned === 0) return say(thumbs.total > 0 ? "Thumbnails are saved." : "Nothing to save yet.");
      return say(`All ${formatCount(copies.done)} offline copies are saved (${formatBytes(copies.bytes)}).`);
  }
}
