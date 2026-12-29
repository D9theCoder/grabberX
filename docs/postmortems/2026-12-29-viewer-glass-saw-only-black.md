# The viewer's glass on the phone saw only black, and the details came and went in jerks

- **Releases:** up to 1.2.37. Reported by the user.
- **Effect:** in Liquid Glass every control over a photo or video was a dark, opaque capsule. In all looks the details of a file moved in steps, most of all as they closed. Going between tabs, between Grid and List, and back from Settings had a short stop.

## Causes

Found by reading the code. None of it was measured on a phone.

1. Glass shows what is in a `Backdrop`. The viewer's held a black ground and nothing else, from the time when the phone's glass could not see a video. The photo was beside it.
2. The panel moved on one spring and the photo on another, started later by a change of state. The filmstrip and the video controls were mounted and taken away in the middle of it, and the file's caption arrived then too.
3. Grid and List were built again at each change, as was every section of Settings. A screen asked the PC again at the moment it came back.
4. The tab bar marked a tab only together with its new screen, and the router took each covered screen out of Android's view tree and put all of it back when it returned.

## Why nothing caught it

The pictures of the viewer have a photo with dark edges, where dark glass looks right. No picture shows a movement, and the frame test measures scrolling.

## Fix

- The photo, the video and the details are in the backdrop, in the viewer and in the player of a processed video.
- The panel tells the photo how far it is, so both move as one. What is under the panel fades and stays mounted. The caption is read ahead.
- Both views of the Library stay, only opened sections of Settings are built, and a screen that has something to show asks the PC after the movement.
- The bar marks the pressed tab first, and the screen follows in the next frame. A covered screen stays in the view tree and is only invisible (`ui/kept-screens.tsx`).

## Prevention

- `glass-place.test.mjs` checks what is in the backdrop, and that no glass is.
- `viewer-and-gestures.test.mjs` checks that the photo moves with the panel.
- `kept-screens.test.mjs` fails when an update of the router moves the files we replace.
- `npm run screens:github -w apps/mobile -- test timing of the tabs` says where the time of a change of tabs goes.
