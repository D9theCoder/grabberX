# Group

The rounded box of rows that settings and choices sit in, on desktop and phone.

- `Group` takes an optional `title` above and one quiet `foot` line below. Rows are divided by inset hairlines.
- `Row` puts a label (and one hint line) left and its control or value right; it wraps when they don't fit.
- A `Switch` or a `Disclosure` is a row of its own.
- A setting that saves as it changes passes `saved`: "Saved" shows beside its name in a place that is kept while empty. Never swap the hint for it, which changes the row's height.
- A hint that follows a choice uses `StackedText`, so the row keeps the height of the longest one.
- Provide: `title`, `foot`, `children`; for `Row`: `label`, `hint`, `children`, optional `saved`.
