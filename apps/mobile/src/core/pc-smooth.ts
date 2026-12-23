/** What the phone does with the PC's answer about smoothing one video. */
import type { PhoneSmoothInfo } from "@grabberx/shared/lib/phone-smooth";

export type PcPlan =
  /** Play the file as it is; `note` says why, when that isn't what was asked for. */
  | { kind: "file"; note: string | null }
  | { kind: "copy"; id: string }
  | { kind: "stream"; length: number };

/** `info` is null from a PC too old to smooth for a phone. */
export function pcPlanOf(info: PhoneSmoothInfo | null): PcPlan {
  if (info === null) return { kind: "file", note: "Update grabberX on the PC to have it smooth videos." };
  if (!info.ok) return { kind: "file", note: info.error };
  if (!info.needed) return { kind: "file", note: null };
  if (info.saved) return { kind: "copy", id: info.saved };
  return { kind: "stream", length: info.duration };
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
