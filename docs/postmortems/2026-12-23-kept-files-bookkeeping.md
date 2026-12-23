# The phone lost track of some files it keeps

- **Releases:** 1.1.39 to 1.2.15. Found by a model of the keep engine, not by a report.
- **Effect:** no file was lost for good. The phone did too much, or cleaned up too little:
  - After an account was let go of, up to 512 of its files were still downloaded.
  - A file that arrived just after it left the list was cleared with the wrong kind, such as a favorite with the opened files.
  - A file that was back in the list could lose its week of grace when the app was closed right after.
  - The half of a file that was here already stayed on the phone.

## Cause

The engine works in rounds of hundreds of files, and what is wanted can change during one. It went on from what it knew at the start of the round:
the list, the reason for each file, and the halves. One note was changed in memory and written only in the next round.

## Why nothing caught it

The tests changed the list between rounds, never during one, and never closed the app in between.

## Fix

`keep-engine.ts` asks before each file whether it is still wanted, keeps the reason of a file that is on its way, writes the note at once, and
drops the half of a file it holds.

## Prevention

`keep-engine.property.test.ts` changes the list, closes the app, fails downloads and clears files at any moment, and then compares the disk with what was
asked for. The inputs that found these four are its examples.
