# Button

- `primary`: the one filled action of a view (Download, Update, Check for updates). `secondary`: the alternative, on a grey fill. `plain`: a link-like action in `accent`. `ghost`: low weight. `danger`: removal.
- Labels are verbs in sentence case: "Download", "Preview files", "Run again".
- A press scales to 0.97. Set `loading` while a click is in flight: a spinner covers the label and the width stays put.
- A label that changes ("Copy" to "Copied", "Select" to "Done") is wrapped in `SwapLabel`, so the button is always as wide as the longest wording.
- A disabled button is 40% opacity; say why nearby when it isn't obvious.
- Provide: `children` (label), `onClick`, optional `variant`, `size`, `loading`, `disabled`.
