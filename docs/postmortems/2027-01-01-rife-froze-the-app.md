# RIFE froze the phone app

- **Releases:** 1.3.0. Reported by the user. Before it, the crash of [2026-12-31](2026-12-31-rife-ended-the-app.md) hid it.
- **Effect:** with smooth motion on RIFE, the app stood still once a video started.

## Cause

Read from the code, not measured on the phone it happened on. The network ran as one piece of work on the graphics card, at the same priority as everything else, and it began at the largest picture (432).
A phone draws its whole screen with the same card, and most cards can't put a piece aside once it runs. The governor makes the picture smaller only after it has seen late frames, which takes seconds. On
top of that the player's thread waited up to a second for each input the card hadn't given back.

## Why nothing caught it

RIFE had still never run on a real phone. On a PC, whose card is many times faster, the same pieces take milliseconds.

## Fix

- The network runs in pieces, and the card rests between them (`motion_in_pieces`, `finish` in `scripts/neural/core`). Android is asked for a queue of low priority (`scripts/neural/priority.mjs`).
- The engine times itself while it opens, and begins at the heaviest picture that leaves the app a quarter of the card's time (`startTier`). When not even the smallest fits, the video plays as it is, and the viewer says so.
- The player's thread waits 40 ms at most, then the frame goes through as it is.

## The first fix smoothed nothing

Reported by the user, before any release. Read from the code and measured on a PC, not on the phone. The fix judged a phone far slower than it was, and then gave up without a word:

- The rests, a third of the work, counted as work, and the time was taken once, on a card that had just been idle. Now rests are left out, and the best of up to eight tries counts.
- Always twelve pieces: handing one over costs the same however small it is. On the PC a frame took 5 to 6 ms at every size from 288 down to 128, so stepping down gained nothing. Now a small picture goes in three to six (`pieces_together`): 4.3 ms at 224 in place of 5.9.
- One late source frame switched smoothing off for ten seconds, then twenty, up to five minutes. Now four in a row do (`fellBehind`).
- A frame had only the time until the next source frame. RIFE now has two (`hold`).

`neural-bench` draws the same frames, byte for byte, before and after.

## Still open

Measured afterwards on a phone with an Adreno 750: a new frame takes 42 to 57 ms at 224, and a video of 30 fps leaves 33. So RIFE still smooths nothing there, and the viewer says so. The causes and a way out are in [issue #95](https://github.com/D9theCoder/grabberX/issues/95).

## Later the same day

After 1.4.0 the user had everything taken out that made smoothing lighter or stopped it (ADR-23). So the engine no longer times itself to choose a size or to give up: **Auto** is 224, the smallest picture, and a RIFE that is too slow
goes on and leaves frames out. The pieces, their rests, the low priority and the wait of 40 ms at most stay, and are now all that keeps the app quick. `startTier` is gone with its tests.

## Prevention

`line.rs` tries that rests don't count as work. That RIFE smooths, and the app stays quick meanwhile, can only be seen on a phone: do that before a
release that changes `scripts/neural`. Nothing may switch smoothing off without `SmoothTrouble`.
