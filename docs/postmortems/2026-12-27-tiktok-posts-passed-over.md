# TikTok updates read the whole list and passed over posts without a word

- **Releases:** all up to 1.2.34, on the PC and the phone. Found by reading gallery-dl after the user asked whether an update reads everything; how often
  a post was lost isn't known.
- **Effect:** every update and check asked for an account's whole list, 15 posts at a time, to find what was new. And a post that couldn't be read, or
  a list that broke off halfway, was missing from then on: later updates stopped above it.

## Cause

- gallery-dl collects every page of a TikTok list before it hands on the first post. The stop at the newest saved post (`--post-filter`) and "stop when
  caught up" (`-T`) end only what comes after that.
- When a page of the list can't be read, gallery-dl takes the pages it has and ends with 0. When a post can't be read it writes an error, goes on, and ends
  with 0 too. grabberX took both for a download that saw everything, so `stopPoint` found no gap.
- A post planned ahead has the number of the day it was uploaded. The stop went by that number, so one uploaded before the newest saved post would have ended the update.
- Downloads at once shared the files out by their place in the list. A post that one of them couldn't read moved every later place for that one alone.

## Why nothing caught it

- `update-model.property` proves that an update that ends well misses nothing. "Ends well" was gallery-dl's exit code, and that it can be 0 with posts left out
  was not in the model.
- No test counted the requests of an update.

## Fix (ADR-51)

- grabberX's own reader (`grabberx_tiktok.py`) asks for the next page only when it is needed, and for none below the point an update stops at.
- A list that breaks off, that TikTok refuses, or that ends above the point an update stops at, fails the download, and so do posts that stop opening midway. A single post that couldn't be had is noted down
  in the account's archive and tried again.
- The stop goes by the day a post came out as well, and several downloads at once share the posts by their numbers.
- `lookForMissedTikToks` makes the next update of each TikTok account whose history shows a failed post read it whole, once.

## Prevention

- `tiktok-updates.test` counts the requests of the real gallery-dl against a pretend TikTok. `scripts/proofs/tiktok.py` plays random histories and looks for a post left behind.
- The first version of the fix still took a refused list page for the end of the list, and let the videos' download clear the note of a missing photo post. The review
  found the first and breaking the fixes on purpose the second, because the pretend TikTok only ever failed in one way. It now refuses, blocks, pins, deletes and ends too soon as well. The last came from a second look at the fix: a list that ends without an error had been listed as a known limit.
  A third look found that "stop when caught up" then moved the stop above what was missing. The histories now begin with such a list often, and accounts in them delete old posts.
- An exit code of 0 says that a program ended, not that it did everything. Read what it does when a part fails before an update relies on it.
