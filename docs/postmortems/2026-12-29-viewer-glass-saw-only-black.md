# The viewer's glass on the phone saw only black, and the details came and went in jerks

- **Releases:** up to 1.2.37. Reported by the user.
- **Effect:** in Liquid Glass every control over a photo or video was a dark, opaque capsule. In all looks the details of a file moved in steps, most of all as they closed.

## Causes

Found by reading the code. None of it was measured on a phone.

1. Glass shows what is in a `Backdrop`. The viewer's held a black ground and nothing else, from the time when the phone's glass could not see a video. The photo was beside it.
2. The panel moved on one spring and the photo on another, started later by a change of state. The filmstrip and the video controls were mounted and taken away in the middle of it, and the file's caption arrived then too.

## Why nothing caught it

The pictures of the viewer have a photo with dark edges, where dark glass looks right. No picture shows a movement, and the frame test measures scrolling.

## Fix

- The photo, the video and the details are in the backdrop, in the viewer and in the player of a processed video.
- The panel tells the photo how far it is, so both move as one. What is under the panel fades and stays mounted. The caption is read ahead.

## Prevention

- `glass-place.test.mjs` checks what is in the backdrop, and that no glass is.
- `viewer-and-gestures.test.mjs` checks that the photo moves with the panel.

## Tried and taken back

Before a release, covered screens and both views of the Library were kept in Android's view tree, to change tabs and views without a stop. It was fast at first, but the app
crashed at a quick change, covered screens took the taps, and by the user's account the frame rate fell after many changes. The cause of the last was not found, so all of it was
taken out. Before trying again, run "Quick changes of Grid and List", "Taps after a change" and "Going round the tabs" in `npm run test:e2e -w apps/mobile`, and measure on a phone.
