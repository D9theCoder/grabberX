# ContextMenu

The app's own right-click menu, also behind every ⋯ button. It replaces the browser's menu everywhere except in text fields, in the desktop app and in a browser alike.

- `surface` fill with `shadow-float`, 5px inner padding, 10px corners. Items are 28px; the one under the pointer or keyboard is `primary`.
- Destructive items (Delete, Delete folder…) use `danger` for the label and icon and come last, after a separator.
- Opens at the pointer on the menu spring, flipped to stay inside the window. Also opens with the Menu key or Shift+F10 on the focused tile, anchored to the tile.
- Arrow keys, Home and End move, Enter chooses. Esc, a click outside or scrolling closes, and focus returns to where it was.
- A tile: Open, Add to favorites, Add to album…, Open with default app (or Open in new tab), Show in folder, Download, Copy image, Copy path, Select, then Delete. A stacked post says how many files it means. With several files selected the labels carry the count ("Download 12 files").
- Empty ground on a page: Back, Forward, Refresh and Go to….
- What is in each menu is in `docs/DESIGN.md` §6.1 and §6.2.
- Provide: `label`, `items` (`label`, `icon`, `shortcut`, `danger`, `disabled`, `onSelect`), `"-"` for a separator (`"separator"` in the app).
