# Instagram stories always said "1 failed"

- **Releases:** up to 1.2.22, since stories can be downloaded. Reported by the user.
- **Effect:** every download of stories ended with "1 failed" although all of them were saved.

## Cause

gallery-dl tries a file's next address when the first one fails, and prints an error for the first. grabberX counted that line as a file that failed.

## Why nothing caught it

The captured output in the tests had files that were saved at once and files that failed for good, and none that was saved at the second try.

## Fix

`isFailedTry` tells an error of one try from a file that failed. gallery-dl prints a line of its own ("Failed to download") when no address worked, and only that one counts.

## Prevention

- `parse-line.test`: lines of one try and lines of a file that failed.
- A line of another program says what happened at that moment. Count at the end of the file, not at each line.
