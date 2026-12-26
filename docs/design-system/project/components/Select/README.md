# Select

A pop-up button for one choice from a longer set: the site, a date range, a sort order. Short sets of two to four use `Segmented`.

- In the app it is built on Base UI Select, so the menu follows the tokens; this preview uses the native control.
- 28px high on `surface` with `shadow-lift`, and up and down arrows at its end.
- Menu items are 28px, 44px where the pointer is coarse; the highlighted one is `primary` and the chosen one has a check.
- In Liquid Glass it is a painted capsule on a page or in a dialog (`fill` with a hairline `line` edge) and glass in a floating toolbar. The menu that grows out of it is glass in both.
- Provide: `label` (accessible name), `options` (`value`, `label`, `disabled`), `value`/`onChange`, optional `disabled`.
