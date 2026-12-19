/** Smooth motion made on the PC, for the video on screen: which address plays, and from where. */
import type { VideoPlayer } from "expo-video";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { phoneSmoothSpeed } from "@grabberx/shared/lib/phone-smooth";
import { fetchPhoneSmooth, makePhoneSmooth, smoothStreamSource } from "../core/api";
import type { Session } from "../core/api";
import { pcPlanOf } from "../core/pc-smooth";
import { savedCopyClip } from "./media-ready";
import { phoneAskOf, recentCopy, rememberCopy } from "./pc-copies";
import type { VideoClip } from "./media-ready";
import { useSmooth } from "./smooth";

const POLL_MS = 2000;
/** RIFE takes minutes over a video, so one that is only swiped past isn't asked for. */
const DWELL_MS = 2000;
/** Several skips in a row ask the PC once, for where the last one lands. */
const SEEK_SETTLE_MS = 300;

/** Where the next source of a video picks up. */
export interface Resume {
  uri: string;
  at: number;
  playing: boolean;
}

/** A stream can't be moved in and doesn't know its own length, so these stand in for the player's. */
export interface Timeline {
  length: number;
  /** Where on the video's clock the stream begins. */
  offset: number;
  /** Where a move still on its way is going. */
  seeking: number | null;
  seek: (to: number, playing?: boolean) => void;
}

export interface PcSmooth {
  /** Null while the PC is being asked about a video that hasn't started. */
  clip: VideoClip | null;
  timeline: Timeline | null;
  note: string | null;
  /** The PC's saved smoothed copy while it is what plays; a stream still being made has nothing to save. */
  saved: string | null;
  /** For when what the PC sent won't play. */
  fail: () => void;
}

interface Shown {
  file: string;
  clip: VideoClip;
  stream: { offset: number; length: number; madeFor: string } | null;
  note: string | null;
  saved: string | null;
}

/** Null when this video isn't the PC's to smooth, and plays as it always does. */
export function usePcSmooth({
  session,
  file,
  original,
  active,
  paused,
  mounted,
  speed,
  player,
  resume,
}: {
  session: Session | null;
  file: OfflineIndexFile;
  /** The file's own source. */
  original: VideoClip | null;
  active: boolean;
  /** The filmstrip is passing by: nothing is asked for. */
  paused: boolean;
  /** A player for this video is already on screen. */
  mounted: boolean;
  speed: number;
  player: RefObject<VideoPlayer | null>;
  resume: { current: Resume | null };
}): PcSmooth | null {
  const { settings, pcMethod, speedLimit } = useSmooth();
  const rate = phoneSmoothSpeed(pcMethod, settings.matchSpeed, speed);
  const ask = phoneAskOf(file, { settings, pcMethod, speedLimit });
  const [shown, setShown] = useState<Shown | null>(null);
  const [seeking, setSeeking] = useState<number | null>(null);
  const [moves, setMoves] = useState(0);
  const current = useRef<Shown | null>(null);
  current.current = shown?.file === file.id ? shown : null;
  const going = useRef<{ file: string; at: number; playing: boolean } | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Streams made for the same moment twice still need their own address, or the player keeps the old one. */
  const sequence = useRef(0);
  const madeFor = `${file.id} ${ask.method} ${ask.target} ${ask.match} ${ask.limit} ${rate} ${moves}`;

  useEffect(
    () => () => {
      clearTimeout(settle.current);
      going.current = null;
      setSeeking(null);
      setShown(null);
    },
    [file.id, active],
  );

  /** Where the picture is, on the video's own clock. */
  function where() {
    if (going.current?.file === file.id) return going.current;
    const on = player.current;
    return { at: (current.current?.stream?.offset ?? 0) + (on?.currentTime ?? 0), playing: on?.playing ?? false };
  }

  function show(clip: VideoClip, stream: Shown["stream"], note: string | null, saved: string | null = null) {
    if (current.current?.clip.uri !== clip.uri) {
      const from = where();
      // A stream already begins there.
      resume.current = { uri: clip.uri, at: stream ? 0 : from.at, playing: from.playing };
    }
    going.current = null;
    setSeeking(null);
    setShown({ file: file.id, clip, stream, note, saved });
  }

  useEffect(() => {
    if (!active || !session || !original || paused || current.current?.stream?.madeFor === madeFor) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const itself = (note: string | null) => show(original, null, note);

    async function look(from: Session) {
      // Asked a moment ago, for this video as a neighbour or the tile a finger went down on.
      const recent = recentCopy(from, ask, rate);
      if (recent !== null) return show(savedCopyClip(from, recent), null, null, recent);
      let plan;
      try {
        plan = pcPlanOf(await fetchPhoneSmooth(from, ask, rate));
        rememberCopy(from, ask, rate, plan.kind === "copy" ? plan.id : null);
      } catch (error) {
        if (live) itself(`${error instanceof Error ? error.message : "Your PC couldn't be asked."} Playing without smooth motion.`);
        return;
      }
      if (!live) return;
      if (plan.kind === "file") return itself(plan.note);
      if (plan.kind === "copy") return show(savedCopyClip(from, plan.id), null, null, plan.id);
      if (plan.kind === "stream") {
        const offset = where().at;
        const source = smoothStreamSource(from, ask, rate, offset, ++sequence.current);
        return show({ ...source, contentType: "progressive" }, { offset, length: plan.length, madeFor }, null);
      }
      itself(plan.note);
      timer = setTimeout(() => void (plan.make ? make(from) : look(from)), plan.make ? DWELL_MS : POLL_MS);
    }

    async function make(from: Session) {
      try {
        await makePhoneSmooth(from, ask);
      } catch (error) {
        if (live) itself(error instanceof Error ? error.message : "That video couldn't be queued.");
        return;
      }
      if (live) timer = setTimeout(() => void look(from), POLL_MS);
    }

    void look(session);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, session, original?.uri, paused, madeFor]);

  if (!active || !original) return null;
  const now = current.current;
  const stream = now?.stream;

  return {
    clip: now?.clip ?? (mounted ? original : null),
    timeline: stream
      ? {
          length: stream.length,
          offset: stream.offset,
          seeking,
          seek: (to, playing) => {
            const at = Math.min(Math.max(0, to), Math.max(0, stream.length - 0.5));
            going.current = { file: file.id, at, playing: playing ?? where().playing };
            setSeeking(at);
            clearTimeout(settle.current);
            settle.current = setTimeout(() => setMoves((count) => count + 1), SEEK_SETTLE_MS);
          },
        }
      : null,
    note: now?.note ?? null,
    saved: now?.saved ?? null,
    fail: () => {
      // A copy remembered from before may have gone on the PC since: it is asked about again next time.
      if (session) rememberCopy(session, ask, rate, null);
      show(original, null, "Your PC couldn't smooth this video.");
    },
  };
}
