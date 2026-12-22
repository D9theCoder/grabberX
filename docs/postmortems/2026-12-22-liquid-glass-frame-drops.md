# Liquid Glass dropped frames while a page scrolled

- **Releases:** 1.0.1 to 1.2.10 hold the code at fault for the pages, and 1.0.5 to 1.2.10 the one for the slider, by the
  history of those lines. How slow a release was is not known: everything below was measured on the branch after 1.2.10,
  whose new header blur and glass buttons draw the page more often, and made it plain to see.
- **Effect:** only in the Liquid Glass look, on a 120 Hz phone. Grids of many small tiles fell to 60-75 frames per second
  and list view was uneven, the line inside the slider's lens lagged behind the lens, and opening a menu during a scroll
  made the scroll stutter. Classic and Material were smooth.

## Cause

A frame at 120 Hz has 8.3 ms.

1. **The page was walked once for each piece of glass.** Glass showed what is behind it by drawing one picture of the
   whole page. Android keeps that picture as a texture, so drawing it again is cheap, but before each frame it still walks
   every view in the picture, once for each place that draws it (`RenderNode::prepareTreeImpl`), with no early exit. The
   header's blur, its buttons and the tab bar each drew a page of 500 to 800 views: 7 to 9 ms on a grid of small tiles.
2. **The slider's line changed its `width`.** Reanimated sets `transform`, `opacity` and colors directly, but a size goes
   through a layout that waits while React works, and React works on every step of a drag. The lens used a transform, so
   the two came apart.
3. **A menu made the header's part of the page grow.** The first fix for 1 gave glass a strip of the page, and a menu
   shared the header's strip, which then grew on almost every frame of the opening.

## Why nothing caught it

- `npm run bench` times our JavaScript in Node. This work is Android's own, on its render thread.
- `npm run test:e2e` reads frame times, but needs an emulator, which has not run on the development PC.
- The same symptom was fixed once before (89c1100, 1.1.13), by keeping the picture as a texture. That ended the repeated
  drawing, not the repeated walk, and no time per part of a frame was measured to show what was left.
- The cost grows with the number of views, so a page of large tiles looked fine.

## Fix

- `PageBands.kt` records only the strip of page behind the glass (50 to 110 views). The walk takes 1.6 to 2.5 ms, and a
  grid of small tiles scrolls at 115 to 120 frames per second.
- The slider's line has a fixed size and moves with `translateX`.
- Glass taller than 220 dp, a menu or a sheet, has a strip of its own, which grows in steps of an eighth of the page.
- Before those, glass stopped repeating work that shows nothing new (dac7dc3; ADR-19, "What keeps it cheap").

Confirmed by eye on a phone: grids, list view, and a menu opened during a scroll.

## What is left

- At the very top or bottom of a list the whole page was still drawn, because Android stretches the list there: 4 to 5 ms.
  After 1.2.11 `ScrollEdges.kt` tells when a list can really stretch, and only then the whole page is drawn. Not measured yet.
- A menu still animates its size through the slow path, 4 to 12 ms on some frames while it opens. No lag is seen.

## Prevention

- `npm run frames -w apps/mobile` measures the walk on a real phone and fails above 3 ms. Run it on a grid of the smallest
  tiles and in list view, in Liquid Glass, after any change to `apps/mobile/modules/liquid-glass` or to where glass sits
  on a page. It fails on the recordings made before the fix and passes on those made after it.
- `npm run frames -w apps/mobile -- --open` measures the same while pages open and close, which a scroll doesn't show.
- `apps/mobile/layout-motion.test.mjs` fails when a new animated style changes a size, a place or a filter. It fails on the old
  slider. The styles that already did are listed in it.
- Never draw the whole page into a piece of glass.
- When only one look is slow, find which part of the frame is slow before changing code.
- Asking the phone for frame times stops the app for 40 to 50 ms. Ask once, after the scroll: a recorder that asked twice
  a second made some of the drops it reported.
