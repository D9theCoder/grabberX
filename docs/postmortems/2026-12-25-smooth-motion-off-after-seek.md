# Smooth motion stopped after a seek

- **Releases:** up to 1.2.25. Reported by the user.
- **Effect:** after some seeks a video on the phone played without smooth motion, although its button was on. Another seek brought it back.

## Cause

Found by reading the code, not measured on a phone. After a seek, source frames come as fast as they are decoded. The frames between them are due before the engine can draw them, so many are missed at once. The pacing took that for a phone that is too slow and chose lighter settings. It never went back up, so a few seeks, or one drag of the seek bar, reached the last step: the video as it is. Only a seek ended that.

A new engine already had time to get going before it was judged. A seek did not.

## Why nothing caught it

The pacing was part of a class that needs a graphics card, so no test could reach it.

## Fix

- The first second of frames after a seek isn't judged, counted from the first frame.
- Smoothing that stopped for the load tries again after 10 seconds, then after twice as long each time, up to 5 minutes.

## Prevention

- The pacing is a class of its own (`Pacing` in `SmoothingProgram.kt`), with rules in `PacingTest.kt`.
- Whatever turns itself off while its button stays on must try again by itself.

## Later

Since January 1, 2027 nothing switches smoothing off for the load any more (ADR-23), and `Pacing` is gone.
