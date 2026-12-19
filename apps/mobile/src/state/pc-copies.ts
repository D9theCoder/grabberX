/**
 * The PC's saved smooth copies, got ready before they are opened. For the videos either side of the one on screen, and
 * the tile a finger goes down on, the PC is asked which copy it has and the phone fetches its start, so swiping to a
 * smooth video starts as fast as an original does.
 */
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import { phoneSmoothSpeed, phoneTarget } from "@grabberx/shared/lib/phone-smooth";
import type { PhoneSmoothAsk } from "@grabberx/shared/lib/phone-smooth";
import { screenFps, warmCopy } from "../../modules/smooth-motion";
import { fetchPhoneSmooth, smoothFileSource } from "../core/api";
import type { Session } from "../core/api";
import { createCopyMemory, pcPlanOf } from "../core/pc-smooth";
import type { Smooth } from "./storage";

/** How long the PC's word that it has a copy is taken without asking again. A copy that went since fails, and the PC is asked then. */
const FRESH_MS = 30_000;
const REMEMBERED = 64;

/** What the PC is asked about one video, as smooth motion is set now. */
export function phoneAskOf(file: OfflineIndexFile, smooth: Pick<Smooth, "settings" | "pcMethod" | "speedLimit">): PhoneSmoothAsk {
  const screen = Math.round(screenFps());
  return {
    account: file.account,
    path: offlineRelPath(file.folder, file.filename),
    method: smooth.pcMethod,
    target: phoneTarget(smooth.settings.target, screen),
    match: smooth.settings.matchSpeed ? "1" : "0",
    screen: String(screen),
    limit: String(smooth.speedLimit),
  };
}

const memory = createCopyMemory({ freshMs: FRESH_MS, most: REMEMBERED });

const keyOf = (session: Session, ask: PhoneSmoothAsk, rate: number) => JSON.stringify([session.baseUrl, ask, rate]);

/** The copy the PC said a moment ago it has for this video, if it did. */
export const recentCopy = (session: Session, ask: PhoneSmoothAsk, rate: number) => memory.recent(keyOf(session, ask, rate), Date.now());

/** `id` null forgets what the PC said, for a copy that turned out to be gone. */
export const rememberCopy = (session: Session, ask: PhoneSmoothAsk, rate: number, id: string | null) =>
  memory.remember(keyOf(session, ask, rate), id, Date.now());

export const forgetCopies = () => memory.clear();

const warming = new Set<string>();

/** Asks the PC whether it has a copy of `file` for how smooth motion is set now, and fetches its start if it has. */
export async function warmSavedCopy(session: Session, file: OfflineIndexFile, smooth: Smooth, speed: number): Promise<void> {
  const ask = phoneAskOf(file, smooth);
  const rate = phoneSmoothSpeed(smooth.pcMethod, smooth.settings.matchSpeed, speed);
  const key = keyOf(session, ask, rate);
  if (warming.has(key) || recentCopy(session, ask, rate) !== null) return;
  warming.add(key);
  try {
    const plan = pcPlanOf(await fetchPhoneSmooth(session, ask, rate));
    if (plan.kind !== "copy") return;
    rememberCopy(session, ask, rate, plan.id);
    const { uri, headers } = smoothFileSource(session, plan.id);
    await warmCopy(uri, headers, plan.id);
  } catch {
    // Only ahead of time: the video is asked about again when it is opened.
  } finally {
    warming.delete(key);
  }
}
