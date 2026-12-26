import { phoneDownloadsAvailable } from "../../modules/phone-downloads";
import { updatesHere } from "../core/update-with";
import { useLibrary } from "./library-context";

/** Whether an update started now runs on this phone: by what was chosen in Settings, and whether the PC is there. */
export function useUpdatesHere(): boolean {
  const { prefs, problem } = useLibrary();
  return updatesHere(prefs.updateWith, { away: problem?.kind === "unreachable", able: phoneDownloadsAvailable });
}
