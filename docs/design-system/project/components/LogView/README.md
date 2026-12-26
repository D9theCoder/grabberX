# LogView

gallery-dl's output. Skipped files (lines starting with `# `) are `ink-2`, warnings `warn`, errors `danger`, saved files `ink`.

- Under a run it is closed behind **Show log** and opens by itself after a failure, 280px high. In History it is a fold, 360px high.
- Rows use `content-visibility: auto` so long logs stay smooth. Give lines a stable `id` when old ones are dropped.
- Auto-scroll only while the reader is at the bottom.
- Provide: `lines` (strings or { id, text, level }), optional `maxHeight`, `label`.
