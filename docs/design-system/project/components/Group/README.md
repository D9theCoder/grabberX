# Group

The rounded box of rows that settings and choices sit in, on desktop and phone.

- `Group` takes an optional `title` above. Rows are divided by inset hairlines.
- Background goes in `info`: an ⓘ beside the title (or beside a `Row`'s or `Switch`'s name in a group without one) that opens it. Never a strip of text under the box. A state, a warning or an answer is never put behind an ⓘ.
- `foot` is only for a line that is used, such as a total with its button.
- `Row` puts a label (and one hint line) left and its control or value right; it wraps when they don't fit.
- A `Switch` or a `Disclosure` is a row of its own.
- A setting that saves as it changes passes `saved`: "Saved" shows beside its name in a place that is kept while empty. Never swap the hint for it, which changes the row's height.
- A hint that follows a choice uses `StackedText`, so the row keeps the height of the longest one.
- `stacked` puts a `Row`'s control under its name, for what needs the width.
- Provide: `title`, `info`, `foot`, `children`; for `Row`: `label`, `hint`, `children`, optional `info`, `saved` and `stacked`.
