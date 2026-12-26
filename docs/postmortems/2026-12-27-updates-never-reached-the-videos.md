# Updates on the PC never came to an X account's videos

- **Releases:** every one whose gallery-dl was from 6 to 29 November 2026 (daily builds 2026.11.06 to 2026.11.29, releases 1.32.20 and 1.32.21).
  grabberX shipped 2026.11.11 up to 1.2.26. Reported by the user: "it always fails to download a certain video, but not on the phone".
- **Effect:** an update of an X account ended well, saved the new photos and left out the new videos. Nothing failed and nothing was
  said. The videos of a post that also had a photo did come, so it looked like chance.

## Cause

X took its one list of an account's media apart, and gallery-dl followed for three weeks: `/media` gave all photos, then all videos. An update
stops at the first post that is here already, and there always is one among the photos. The videos after it were never listed.

gallery-dl put the one list back on 29 November. The phone fetches the newest gallery-dl every three days, so it was right again. On the PC
the copy in `%APPDATA%\gather\bin` was made once, at the first start, and only the user could renew it.

## Why nothing caught it

`update-model.property` proves that an update misses nothing for a site that lists newest first. That the list *is* newest first was
taken for granted. It is what another program does, and it changed in a file we fetch.

## Fix

- `listsPhotosFirst` names the versions that do this, and for them each kind is a step with its own list (`/media?filter=photo`, `?filter=video`).
- `seedGalleryDl` puts the gallery-dl of a new grabberX over an older copy, once for each release. One the user updated further stays.
- The bundled gallery-dl is 2026.12.26.
- `lookForMissedVideos` makes the next update of each X account read it whole, once, as nothing on record says which posts were passed over.

gallery-dl from 5 December on also refuses a small file whose size the server doesn't say ("No data received"), if all of it came at once.
The page reader's tests found that before the release, and `grabberx_page.py` corrects the count for its own downloads.

## Prevention

- `update-model.property`: a gallery-dl that lists photos first, known and not known; `seed-gallery-dl.property`; `missed-videos.test`.
- Before pinning another gallery-dl, run `npm test -- page-reader` with it and list an X account that has both kinds: the ids must fall from the first to the last.
- An update depends on the order of the site's list. When a file is missing and nothing failed, look at that order first.
