/** The engines of a job Android starts with the app closed: no screens, only what is saved on the phone and the PC's list. */
import type { OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import { setTrustedPcs } from "../../modules/system";
import { fetchAccess, fetchListing, keptCopySource, originalSource, probeKeptCopy, probeMedia } from "../core/api";
import type { Session } from "../core/api";
import { keepsUp } from "../core/background";
import { favoritesOf } from "../core/favorites";
import { keepPlan } from "../core/keep";
import { KeepEngine } from "../core/keep-engine";
import type { KeepSource } from "../core/keep-engine";
import type { Listing } from "../core/listing";
import { withPendingFavorites } from "../core/pending-favorites";
import { mergePhoneFiles, phoneCopyOf } from "../core/phone-files";
import { ThumbEngine } from "../core/thumb-engine";
import { phoneNow, startPhoneFiles } from "./phone";
import { savingBlockedBy, setPcTransfers, setSaving } from "./saving";
import type { Engines } from "./saving";
import {
  keepStore,
  loadListing,
  loadPendingFavorites,
  loadPrefs,
  loadSession,
  preloadStoreFolders,
  prefsUnreadable,
  saveListing,
  savePrefs,
  sessionUnreadable,
  thumbStore,
} from "./storage";

/** Where the PC has a file: a job runs at home, so it never goes to Google Drive. */
export const pcSourceOf = (session: Session, file: OfflineIndexFile, quality: OfflineQuality): KeepSource =>
  quality === "original" ? { kind: "url", ...originalSource(session, file) } : { kind: "copy", ...keptCopySource(session, file, quality) };

/** Null when there is nothing to do, the PC doesn't answer, or `isMine` says someone else took over meanwhile. */
export async function makeEngines(isMine: () => boolean): Promise<Engines | null> {
  const [session, saved, prefs, preloaded] = await Promise.all([loadSession(), loadListing(), loadPrefs(), preloadStoreFolders(), startPhoneFiles()]);
  // What can't be read says nothing of what was chosen.
  if (!isMine() || sessionUnreadable() || prefsUnreadable()) return null;
  setSaving({ paired: session !== null, prefs });
  if (!session || !prefs.saveInBackground || !keepsUp(prefs)) return null;
  setTrustedPcs(session.pin ? [session.pin] : []);
  let listing: Listing | null = saved;
  try {
    const [access, result] = await Promise.all([fetchAccess(session), fetchListing(session, saved)]);
    if (!isMine() || result.kind === "disabled") return null;
    if (access.limits) setPcTransfers(access.limits.transfers);
    if (result.kind === "listing") {
      listing = result.listing;
      void saveListing(listing).catch((error) => console.warn("Couldn't keep the listing.", error));
    }
  } catch {
    // Away, or turned away by the PC, which the app says when it is opened.
    return null;
  }
  if (!listing || listing.files.length === 0) return null;

  const thumbs = new ThumbEngine({
    session,
    store: thumbStore,
    pc: { check: fetchAccess, probe: probeMedia },
    onSavedAll: () => {
      const next = { ...prefs, thumbs: { ...prefs.thumbs, saving: false } };
      setSaving({ prefs: next });
      void savePrefs(next).catch(() => {});
    },
    onRevoked: () => {},
    blockedBy: savingBlockedBy,
  });
  thumbs.load(preloaded.thumbs);
  thumbs.setFiles(listing.files);

  const keep = new KeepEngine({
    store: keepStore,
    sourceOf: (file, quality) => pcSourceOf(session, file, quality),
    probe: (uri) => probeKeptCopy(session, uri),
    blockedBy: savingBlockedBy,
    onlyAdds: true,
  });
  keep.load({ names: preloaded.kept, notes: preloaded.keptNotes });
  const shown = withPendingFavorites(mergePhoneFiles(listing, phoneNow().files), loadPendingFavorites());
  if (shown) {
    const favorites = prefs.keep.favorites ? favoritesOf(shown).source : null;
    const files = shown.files.filter((file) => !phoneCopyOf(file.id));
    keep.setWanted(keepPlan(files, prefs.keep, (file) => favorites?.has(file.id) === true).wanted);
  }
  return { thumbs, keep };
}
