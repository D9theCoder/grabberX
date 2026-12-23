# A kept file could be joined from two copies

- **Releases:** all that keep files in a smaller quality on the phone, up to 1.2.15. Found by a model of the keep engine, not by a report.
- **Effect:** a video or picture kept in a smaller quality could be broken: its first part from one copy, the rest from another. The
  phone took it for whole, so it stayed.

## Cause

A download that is cut off goes on from its last byte. The half file's name held the file, its version and the quality, but
not which copy it was of. The PC can clear its copies and make one again, on the graphics card instead of the processor, or with a
newer grabberX. The new copy has another size. The phone then asked for the rest of the new one, and got to exactly the size the PC had
said, which was the only check.

The name of an original holds its version, so originals were never at risk.

## Why nothing caught it

- The tests for a download that goes on had one copy.
- The size was right.

## Fix

The half file of a smaller copy has the copy's size in its name (`<key>.<bytes>.<quality>.part`). Another size starts over, and
the old half goes. Halves from older versions of the app are thrown away.

## Prevention

`keep-engine.property.test.ts` has a disk that knows which copy each part of a file came from. A file joined from two fails it, whatever its size.
Whenever something goes on from a half, its name must say what it is half of.
