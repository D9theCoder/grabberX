# A record could be lost, or look missing, while it was replaced

- **Releases:** 0.1.0 to 1.2.15. Found when the queue's rule failed once in a while on a very busy PC.
- **Effect:** on a PC under heavy load:
  - The last write of a download's record was given up, so a finished download stayed "running" on the disk. After a restart it
    showed as interrupted, and the next update read further down than it had to.
  - For up to half a second, a file that was being replaced did not exist. Settings read in that moment were the defaults, also the
    default library folder, and a record in the history was "not found".

## Cause

State files are written beside the old one and renamed over it. On Windows that is not one step for everybody else:

- The rename is refused (`EPERM`) while any program has the file open. It was tried for 0.4 seconds. Measured with 30 processes at once, Windows
  refused all of them for more than 0.8 seconds in the same moment.
- Between the old file and the new one there can be none (`ENOENT`). Readers took that for "never saved".

## Why nothing caught it

- It needs a busy machine: 0 of 5,400 writes failed with 12 busy workers, 60 of 60,000 with 30.
- The failure had been seen once before and was put down to the load of the test. **It was the load, and it was a bug.**

## Fix

`fs-retry.ts`: `replaceFile` asks for five seconds and tells readers that it is at work; `readText` and `statOf` wait for it before they believe
that there is no file. Everything that reads or replaces a state file goes through these. The same measurement afterwards: no write lost, and no file missing.

## Prevention

- `replace.property.test.ts` plays such a Windows: it refuses ten times and then has no file for a while. What is read must be what was saved last.
- Never call `rename`, `readFile` or `stat` on a state file directly.
- A rule that fails only now and then has found something. Repeat it under load with notes on every step until the cause is known.
