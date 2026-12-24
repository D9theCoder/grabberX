import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import type { SiteId } from "@grabberx/shared/lib/spec";

/** What the list of accounts to sync shows of one, besides its folder. */
export interface DrivePickerAccount {
  cover?: GalleryItem;
  site?: SiteId;
  account?: string;
}
