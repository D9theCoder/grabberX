/** What the phone does with the PC's answer about smoothing one video. */
import type { PhoneSmoothInfo } from "@grabberx/shared/lib/phone-smooth";
import { formatLeft } from "@grabberx/shared/lib/smooth-cache";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";

export type PcPlan =
  /** Play the file as it is; `note` says why, when that isn't what was asked for. */
  | { kind: "file"; note: string | null }
  | { kind: "copy"; id: string }
  | { kind: "stream"; length: number }
  /** Play the file while the PC works; `make` when it hasn't been asked to yet. */
  | { kind: "wait"; note: string; make: boolean };

function progressNote(item: SmoothItem): string {
  if (item.state === "waiting") return "This video is waiting its turn on your PC.";
  if (item.note) return `Your PC is smoothing this video. ${item.note}.`;
  const left = formatLeft(item.left);
  return `Your PC is smoothing this video: ${Math.floor(item.progress * 100)}%${left ? `, ${left}` : ""}.`;
}

/** `info` is null from a PC too old to smooth for a phone. */
export function pcPlanOf(info: PhoneSmoothInfo | null): PcPlan {
  if (info === null) return { kind: "file", note: "Update grabberX on the PC to have it smooth videos." };
  if (!info.ok) return { kind: "file", note: info.error };
  if (!info.needed) return { kind: "file", note: null };
  if (info.saved) return { kind: "copy", id: info.saved };
  if (!info.ai) return { kind: "stream", length: info.duration };
  if (!info.ai.ready) return { kind: "file", note: "Set up the AI engine on the PC first, under Settings, then Motion." };
  const item = info.ai.item;
  if (!item) return { kind: "wait", note: "Asking your PC to smooth this video.", make: true };
  if (item.state === "failed") return { kind: "file", note: item.note ?? "Your PC couldn't smooth this video." };
  return { kind: "wait", note: progressNote(item), make: false };
}

/** What the player is given, as far as buffering goes: one of the PC's saved copies, its live smoothing, or anything else. */
export function smoothSourceKind(uri: string): "copy" | "stream" | "plain" {
  if (uri.startsWith("content://")) return uri.includes(".smoothcopy/") ? "copy" : "plain";
  if (uri.includes("/m/api/smooth/file?")) return "copy";
  return uri.includes("/m/api/smooth/stream?") ? "stream" : "plain";
}

/** Which saved copy the PC said a moment ago it has for a video, for up to `freshMs`, the newest `most` of them. */
export function createCopyMemory({ freshMs, most }: { freshMs: number; most: number }) {
  const known = new Map<string, { id: string; at: number }>();
  return {
    recent(key: string, now: number): string | null {
      const entry = known.get(key);
      return entry && now - entry.at < freshMs ? entry.id : null;
    },
    /** `id` null forgets what was said. */
    remember(key: string, id: string | null, now: number) {
      known.delete(key);
      if (id === null) return;
      known.set(key, { id, at: now });
      // Oldest first out.
      for (const oldest of known.keys()) {
        if (known.size <= most) break;
        known.delete(oldest);
      }
    },
    clear: () => known.clear(),
  };
}
