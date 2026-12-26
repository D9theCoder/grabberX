# Button

- `primary`: the one filled action of a view (Download, Update). `secondary`: the alternative, on a grey fill. `plain`: a link-like action in `link`. `ghost`: low weight. `danger`: removal.
- Sizes: `md` (30px), `sm` (28px) inside bars and rows, `lg` (40px, 15px text) for the main action of a page that has little else on it.
- Labels are verbs in sentence case: "Download", "Preview files", "Run again".
- A press scales to 0.97. Set `loading` while a click is in flight: a spinner covers the label and the width stays put.
- A label that changes ("Copy" to "Copied", "Update" to "Queued") is wrapped in `SwapLabel`, so the button is always as wide as the longest wording.
- `icon` is for the other looks: Liquid Glass shows it alone, with the words as its name and tooltip, and shadcn shows both. Classic shows the words.
- In Liquid Glass a button is glass only in a floating bar (toolbar, selection bar) or over photos and video. On a page, in a row or in a dialog it is a painted capsule, in Hybrid and in Liquid: `fill` with a hairline `line` edge, or `primary` for the main one.
- A disabled button is 40% opacity; say why nearby when it isn't obvious.
- Provide: `children` (label), `onClick`, optional `variant`, `size`, `loading`, `disabled`, `icon`.
