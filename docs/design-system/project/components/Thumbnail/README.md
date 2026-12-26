# Thumbnail

One tile in the gallery grid, for one post. A button named after the file, so screen readers and keyboard users get "1800000000000000001_1.jpg", not "image".

- Keeps the file's aspect ratio; rows are justified to the grid's width. 1px `line` border, `ink` on hover and when selected.
- Images load a cached 480px WebP, never the original. Videos show a poster, a play glyph and the length, and never keep a playing `<video>`.
- **Badges** on `stage` at 80 percent: top right the number of files when a post has more than one, bottom left play and length on a video, top left a cloud for a file that is only on Google Drive. A partly watched video has a 3px bar along the bottom.
- **Favorite:** a star bottom right on hover and focus, which stays when it is on.
- Only one tile in the grid takes Tab. Arrow keys move between tiles, Enter opens the Lightbox.
- Select mode (`selectable`): a 20px check box in the top-left corner, and the star hides. A selected tile shrinks to 0.9 inside a 2px `ink` ring, and its check is filled. The tile becomes a toggle (`aria-pressed`). Click toggles, Shift+click selects the range, and press-and-drag draws the `g-marquee` rectangle and selects every tile it touches.
- Right-click opens the `ContextMenu` for that tile; when the tile is part of the selection it acts on all of it.
- Provide: `name`, `width`, `height`, `kind`, `duration`, `count`, `favorite`, `progress`, `active`, `selectable`, `selected`.
