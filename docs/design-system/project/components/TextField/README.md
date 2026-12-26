# TextField

A labelled single-line input with an optional hint or error underneath. Inside a `Group` a field is a row of its own (`InputRow` in the app); the Download page's account field is a larger version of it.

- Always give a visible `label`. Placeholders are examples, never the label.
- Use `prefix="@"` for X handles and `mono` for anything machine-like (handles, sizes such as `2M`, templates).
- `error` replaces the hint, turns the border `danger` and is announced with the input.
- Dates use the native `type="date"` in Classic and shadcn: no date-picker library. Liquid Glass has the kit's reel of wheels.
- In Liquid Glass a field on a page or in a dialog is a painted capsule, never glass, in Hybrid and in Liquid: `surface` with a hairline `line-strong` edge. Only a search field in a floating toolbar is glass.
- `tag` is a quiet qualifier after the label, such as "beta".
- Provide: `label`, `value`/`onChange` (or `defaultValue`), optional `hint`, `error`, `prefix`, `mono`, `tag`, any input attribute.
