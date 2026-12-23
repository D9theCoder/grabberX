# Clearing History left runs behind, or they came back

- **Releases:** up to 1.2.18. The phone's part since it downloads by itself (1.1.43), by the history of the lines at fault.
- **Effect:** after **Clear history** on the PC or **Clear finished runs** on the phone some runs were still there, or were
  back a moment later: mostly ones that hadn't ended well, which made it look as if only the good ones were removed.

## Cause

There were five, each for other runs:

1. **The phone's own downloads were never cleared.** History on the phone shows the PC's runs and its own as one list. Clearing
   asked the PC only. A run the phone had sent was hidden because the PC had it too, so once it was gone there, the phone's
   record of it showed again.
2. **A phone's run whose files couldn't all be sent came back at each sync.** The phone first says that the run is arriving,
   and the PC wrote it into History as interrupted every time.
3. **A record only the disk called running.** The queue ends such records when it starts, not later. One whose last write
   failed was "active" until the next start, and active runs are not cleared.
4. **A record Windows didn't let go** (a virus scanner, a backup) stayed, and was counted as cleared.
5. **A record that can't be read** and a log without a record stayed on the disk for good. No list showed them.

## Why nothing caught it

- The tests cleared runs that a test had saved, on a disk that never refuses, with no phone.
- A delete that failed was ignored on purpose, and nobody looked at what was left.

## Fix

- The phone clears its own runs too. One the PC doesn't have in full is only hidden: its record says which files go with it.
- A run the PC has in full is the PC's to show. The PC remembers which arriving runs were cleared.
- Clearing asks the queue which runs are really going or waiting, tries a busy file for about a second, and says how many
  stayed.

## Prevention

- `history.property.test.ts` clears any mix of records on a disk that refuses, beside runs that are really in the line.
- `phone.property.test.ts` has the phone's side.
- What is on two devices has to be removed on both. An error that is swallowed must at least be counted.
