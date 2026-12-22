# Glass was gone after the app came back

- **Releases:** 1.0.5 to 1.2.14, by the history of the line at fault. It was reported on 1.2.14.
- **Effect:** in Liquid Glass, after leaving the app and opening it again, switches had no knob, segmented controls and the tab
  bar had no lens, and buttons on a page were bare words. Each came back when it was touched or its screen was made anew.

## Cause

When an app leaves the screen, Android empties every `RenderNode` in its window to give the memory back. On return it draws
every view again, and `onDraw` is expected to record what it needs. `LensLayers` skips the recording when neither the glass nor
what is behind it has changed, and that was still true. It then found its layer empty and drew nothing.

Glass over a page looked right, because the page behind it is drawn again on return and so counts as changed. Glass that looks
at no page, a button on it or a lens at rest, has nothing behind it that changes.

## Why nothing caught it

- The saving was measured and looked at while the app stayed open. Leaving it and coming back was not tried.
- Whether the layer still existed was asked only before drawing it, where the answer hid the fault, not before the skip.
- No test runs the native glass, and no emulator runs on the development PC.

## Fix

`LensLayers.held()`: a layer counts as current only while Android still has what was recorded in it.

## Prevention

- `apps/mobile/glass-layers.test.mjs` fails when code that keeps a layer doesn't ask `hasDisplayList()`, and when a new file
  starts to keep one. It reads the code only: it can't see the glass.
- After a change to the glass, leave the app for the Home screen, come back, and look at a switch, a segmented control, the tab
  bar and a button on a page.
