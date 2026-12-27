# The phone's updates read whole accounts again

- **Releases:** all in which the phone downloads by itself, up to 1.2.34. Found after the user asked whether an update reads everything: a site that is asked for an account's
  whole list at every update soon says "later".
- **Effect:** an update of an account that only the phone has read its whole list, 100 pages for one new photo, when the account had fewer than 20 videos, when the update before was
  cut off, or while one file couldn't be downloaded. Two rarer faults left files out for good, see below.

## Cause

- The only stop such an update had was gallery-dl's "20 files in a row that are here", for photos and for videos apart. An account with 12 videos never has 20 of them.
- After a run that saved files and didn't end well, even that stop has to go, or posts under the saved ones would be skipped for good (`2026-12-23-updates-skipped-posts.md`). Nothing was
  kept of how far the run had come, so the next one began anew. A single file that the site doesn't give fails a run as well, so one dead video made every later update read everything.

Looking for what else could go wrong, two faults turned up that lost files without a word:

- An account of photos that the PC knows, set to photos and videos on the phone, stopped at the PC's newest photo. Its older videos never came.
- A phone's download can go on hours after it began, for photos and for videos apart. On the PC its files arrived above posts that nobody had, and the PC's next update took the newest of them for its stopping point.

## Why nothing caught it

- `update-model.property` asks whether a file is missing, and never how much was read to find out. It knows the PC's updates only.
- The phone's rule had a test for the setting it chose, and none that played an account through several updates.

## Fix (ADR-52)

- A download on the phone writes down how far it gets, page by page, and which posts have a file missing. The next one begins there.
- A file that failed is asked for again by its post's own address, whatever was saved since.
- The PC's stopping point counts on the phone only for what the PC takes too, and a late download of a phone moves nothing on the PC.

## Found before the release

The review of the fix let one page of the list come back empty. The download took it for the end, said that all was well, and nothing looked below it again. gallery-dl does the same with some
answers that name an error. The old rule had hidden this for small accounts, because it read them whole each time. Now a page without posts is asked for again, a list that ends too early fails the
update, and an end is believed only after it was the same in three looks a day apart. A TikTok post that answered with an error also made every update read the whole list; it is tried like any other now.

A second look found two more. One Bluesky post dated ahead moved the stopping point into the future, and every post after it was missed. And for an account that deletes its oldest posts day by day,
the end was never the same three times, so its updates failed for good. The times in a list are claims too, and "the same end" has to allow for one that moves up.

## Prevention

- `phone-model.property` plays an account with its phone and PC through any events, and counts the pages of the last update. `phone-walk.test` does the same with the phone's real Python and gallery-dl.
- The pretend sites refuse and end early too, in every way gallery-dl was found to pass over. "The list is over" is a claim of the site like any other.
- A stop may only stand where nothing is missing below it. What isn't known must be read again, or written down while it happens.
