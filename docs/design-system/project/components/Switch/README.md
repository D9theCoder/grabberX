# Switch

An on/off setting that applies right away, used as a row in a `Group`. The label and hint sit left, the switch right. On is `primary`; phones draw it larger, with iOS proportions.

- Write the label as the "on" state: "Stop when caught up", not "Don't continue".
- Use a hint for the consequence, not a restatement.
- With `changed` the hint ends in "Changed · Reset", as under Options.
- Provide: `label`, `checked`/`onChange` or `defaultChecked`, optional `hint`, `disabled`; in the app also `info` and `saved` (as on `Row`), `changed` and `onReset`.
