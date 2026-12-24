# An album beside its namesake updated an account that doesn't exist

- **Releases:** up to 1.2.22. Reported by the user.
- **Effect:** when Instagram's claude came after X's claude, its album was called `claude_instagram`. An update could ask Instagram for "claude_instagram", say that the
  account doesn't exist, and pause it.

## Cause

A form that didn't know the account filled in the folder's name. The run then failed, but passed for the truth: every later update repeated its account.

## Why nothing caught it

The tests made the album by a download, whose run had the right username. None went on from an album whose runs were gone from the history.

## Fix

A failed run that asked for a folder's name says nothing about the account (`askedForFolderName`), and the pause it caused is taken back. The ending is taken off only while the
album of the plain name is there too. Where nothing tells the account, it is asked for (ADR-49).

## Prevention

- `folder-site.test`: albums with an ending, with and without their namesake, and someone who is really called that.
- `set-account.property`: what the user sets stands, whatever was there before.
- A name made for a person to read is no record. Keep what it was made from.
