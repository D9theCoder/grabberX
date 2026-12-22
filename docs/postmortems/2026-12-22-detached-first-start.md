# Away from the PC, the app opened empty or without Google Drive

- **Releases:** 1.1.36 (the first that reads Drive on the phone) or 1.1.37 to 1.2.11, by the history of the lines at fault. Fixed in the
  release after 1.2.11.
- **Effect:** two things, both only away from the PC. After Drive was set up, its files could stay missing for good, and
  the viewer said they would show once the PC could be reached. And the app could open on an empty screen.
- **How sure:** the missing Drive files were reproduced in a test of the old code. The empty screen was not seen: it is the one
  way found by reading the start that leaves the screen empty only when away.

## Cause

- **Drive.** Drive's folder is made on the first sync, the encryption key only when the user asks for it. A phone that got its
  access in between listed everything as locked, saved that, and from then on read only what changed. Google doesn't count
  a new key on our side as a change, so those files never came back.
- The first list was read only once the PC was gone, over mobile data and without a word, so even a good setup began with
  the message about the PC. The keystore answering "nothing" once was also taken for "no access" until the app closed.
- **Empty screen.** The app draws nothing until its start is over. Away from the PC, that start also waited for Android's keystore
  and for Drive's saved list, with no limit and nothing to catch a failure. The launch screen leaves after 8 s either way.

## Why nothing caught it

- The tests listed Drive with a key from the start, and began with access in place.
- The app was tried at home, where the start skips the keystore and Drive.

## Fix

- Items that were locked are listed again under new access, and the first list is read while the PC is still there.
- The viewer and an empty Library say that Drive is being read, or why it can't be.
- The start waits at most 2.5 s for what the first screen can do without (`within`), and ends whatever fails.

## Prevention

- A cache built with less access than there is now is not a base for reading only what changed. Save what it was made with.
- Nothing that isn't needed to draw the first screen may hold up `booting`. New work there goes through `within`.
- `state/drive.test.ts` sets Drive up in the order a person does: access first, the key later.
