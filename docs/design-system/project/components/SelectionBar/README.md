# SelectionBar

The bar for select mode in the gallery. It sticks to the bottom of the grid while select mode is on.

- Enter select mode with the Select button above the grid, the `S` key, Ctrl+A, `Space` on a tile, Ctrl or Shift+click, the context menu's Select, or by pressing and dragging over tiles. Leave it with Done or Esc.
- Left: the count and size in `label` weight 600, tabular numerals ("12 files selected · 48 MB"). Then Select all and Clear as ghost buttons.
- Right, small buttons: Favorite, Add to album, Download, Delete (`danger`), Done (ghost). In one of the user's albums also Remove from album. All but Done are disabled with nothing selected.
- Download saves one file as itself and several as one zip; when they can't go into one zip, a red line in the bar says why. Delete asks once, naming the count, then moves the files to the Recycle Bin (from source they are deleted for good, and it says so); the archive is never touched, so nothing downloads again.
- `surface` fill, `line-strong` edge, `radius-lg`.
- On the phone it takes the tab bar's place: Save to phone, Keep here, Share, Favorite and Delete in equal columns, icon over word, with Cancel, the count and Select all in the header.
- Provide: `count`, `bytes`, `zipProblem`, `onSelectAll`, `onClear`, `onFavorite`, `onAddToAlbum`, `onDownload`, `onDelete`, `onDone`, optional `onRemoveFromAlbum`.
