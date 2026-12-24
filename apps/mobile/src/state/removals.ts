/**
 * Google Drive lets go of a file once neither the PC nor a phone has it. Only the phone knows what it downloaded itself, so
 * it answers the PC's list of deleted files each time it reads the library.
 */
import { act, ApiError } from "../core/api";
import type { Session } from "../core/api";
import { heldAmong } from "../core/removals";
import { phoneDownloadsAvailable, readPhoneFiles } from "../../modules/phone-downloads";

/** The PC's list comes in parts; more than this many wait for the next time. */
const MAX_PARTS = 100;
let busy = false;
/** A PC from before this, which refuses the question. */
let tooOld: Session | null = null;

export async function answerRemovals(session: Session): Promise<void> {
  if (busy || tooOld === session) return;
  busy = true;
  try {
    let { removals } = await act(session, { action: "drive.removals" });
    for (let part = 0; part < MAX_PARTS && removals && removals.ids.length > 0; part++) {
      // Read anew from the phone's own records: a list that wasn't read yet would say that nothing is here.
      const own = phoneDownloadsAvailable ? await readPhoneFiles() : [];
      ({ removals } = await act(session, { action: "drive.removals", stamp: removals.stamp, held: heldAmong(removals.ids, own) }));
    }
  } catch (error) {
    // Without an answer Google Drive keeps the files, and the next read of the library asks again.
    if (error instanceof ApiError && error.kind === "refused") tooOld = session;
  } finally {
    busy = false;
  }
}
