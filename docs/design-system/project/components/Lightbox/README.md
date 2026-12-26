# Lightbox

The viewer. It opens over the grid when a tile is chosen, and the tile unfolds into it. The address gains `?file=<path>`, so a reload keeps the place, and Esc returns focus to the tile.

- Ground is the `stage` token (near-black) with `on-stage` for text and controls, the same in the light and dark themes. The focus ring is `on-stage` inside it.
- Header: Close, "3 of 128", the file's name, and "2 of 4 in this post" for a stacked post. Actions: Favorite, Download, Slideshow, Details, Show in folder, Copy path, Delete, Fullscreen.
- The original, fit to the screen. Scroll or pinch to zoom, double-click a photo for 100 percent, drag to pan.
- A filmstrip under the stage has every file in the grid's order; it can be swiped or dragged to go through them fast.
- Videos use the app's own control bar under the stage, never the browser's, so zoom scales only the picture: play, back and forward 5 seconds, a scrubber with time, mute and volume, Loop, Autoplay, smooth motion, speed (0.1× to 3×) and fullscreen. Fullscreen is the page's, not the video's.
- On a video, a click plays or pauses, and a double-click on the left or right third skips 5 seconds.
- Autoplay, volume, mute and smooth motion are remembered between visits. Speed is kept for one viewer.
- Keys: left and right move, `L` favorite, `I` details, `F` fullscreen, `R` a random file, `+` `-` `0` zoom, Space plays, Delete asks, Esc closes.
- From one file to the next it dissolves in 120 ms; nothing slides.
- `role="dialog"` with `aria-modal`, a focus trap, and the image's alt text is its filename.
- The details panel (caption, date, link, account, size, dimensions, path) is hidden by default.
- Everything else is in `docs/DESIGN.md` §6.4.
- Provide: `name`, `position`, `total`, `actions`.
