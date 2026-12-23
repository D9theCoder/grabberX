# Choices of the user could be lost or taken over

- **Releases:** 0.1.17 to 1.2.15 (one post), 0.2.4 to 1.2.15 (rename with Drive), 1.1.0 to 1.2.15 (processed videos). Found by rules, not by a report.
- **Effect:**
  - **One X post** downloaded from the phone changed what the account's next **Update** took. A "photos only" account could get all its videos, and
    one that takes everything could leave its videos out from then on.
  - Renaming a folder forgot that its files stay on this PC, and, with Drive off at that moment, also that it syncs.
  - Two settings of processed videos saved at once (Motion and Storage each save a part): one was lost.

## Cause

- An update repeats the account's latest download. A post asked for by its link was left out of that, but one asked for by its id was not, although it
  says just as little about the account.
- The rename went through a function that began with "if Drive is on", and it knew only one of the two lists.
- Read, change, write, with nothing to keep two of them apart.

## Why nothing caught it

- The model of the updates had single posts in it, but always with "all files", so nothing could differ.
- The rename was tested piece by piece. No test renamed a folder and asked for everything that is kept of it.

## Fix

- `isOnePostRun` (`shared-link.ts`) means both kinds of single post, and `buildUpdateSpec`, `phoneUpdateSpec` and `stopPoint` ask it.
- `renameDriveAccountSetting` renames both lists, with Drive on or off.
- `smooth/cache.ts` saves one change at a time, on top of what is saved.

## Prevention

- `update-model.property` downloads single posts with any choice of files, and an update must keep the account's own.
- `state.property`: "all that is kept of an account follows its folder to a new name" goes through the real rename and compares every list.
  **Anything new that is kept by an account's name goes into that rule.**
