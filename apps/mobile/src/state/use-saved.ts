import { useMemo, useRef } from "react";
import { phoneCopyOf } from "../core/phone-files";
import { savedListingOf } from "../core/saved";
import type { SavedLibrary } from "../core/saved";
import { useKept } from "./keep";
import { useLibrary } from "./library-context";
import { useCachedCopies } from "./smooth-copies";

/** Everything this phone can open by itself, as a filtered `Listing` for the Gallery-style Offline tab. */
export function useSaved(active: boolean): SavedLibrary | null {
  const { listing, keep } = useLibrary();
  const kept = useKept();
  const smoothed = useCachedCopies();
  const last = useRef<SavedLibrary | null>(null);
  return useMemo(() => {
    if (active || last.current === null) {
      last.current =
        listing || smoothed.length > 0
          ? savedListingOf(listing, (file) => phoneCopyOf(file.id)?.size ?? keep?.bytesOf(file) ?? null, smoothed)
          : null;
    }
    return last.current;
    // `kept` says that what the lookups answer has changed.
  }, [active, listing, keep, kept, smoothed]);
}
