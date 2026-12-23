# Downloads could run out of turn, or on after a Stop

- **Releases:** the first two since 0.1.0, the third 1.2.13 to 1.2.15. Found by a model of the queue, not by a report.
- **Effect:** small and rare, each within a few milliseconds of another event:
  - A download could start in a folder while the one before it still closed: it read the archive and wrote its record. The
    newest post noted for the first run could then be one of the second.
  - Of two downloads that waited for one folder, the later one could go first.
  - A download that was stopped while its page asked for a real person said "running" again, and then "stopped".

## Cause

Each is a decision made before a wait and used after it.

- A run left the list of active ones before it was closed, so its folder looked free. The next feature on that place, moving a
  single file to **Singles**, would have made it a real fault: a download into a folder that is being emptied. It was found before that was released.
- The queue walks a copy of the line and waits while it starts each run. A folder that became free during such a wait went to whoever came
  next in the copy, not to the one that had waited longest.
- After a page was read another way, the run was set to "running" without looking whether a Stop had landed.

## Why nothing caught it

Each test had one order of events. Every write took no time, so nothing ever landed in between.

## Fix

`run-queue.ts`: a run that closes still counts for its folder (`ending`); after each start the line is read again from the top, and a folder
that was passed over stays passed over; "running" is written only when no Stop was asked for.

## Prevention

- `run-queue.property.test.ts` adds, ends and stops downloads in any order while every write to the disk takes a moment.
  `scripts/proofs/queue.py` visits every state of the model, and `--without` shows what each guard is for.
- After every `await` in the queue, read again what you decided on before it.
