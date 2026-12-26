# Disclosure

A row in a `Group` that opens in place: Options and Terminal command on the Download page (`DisclosureRow` in the app).

- The value on the right says whether anything is changed ("Defaults", "2 changed"), so nothing is hidden by surprise.
- The chevron turns as it opens, and the content fades in under a hairline. A button with `aria-expanded`; the content exists only while open.
- Provide: `title`, `children`, optional `meta`, `defaultOpen`; in the app `label` and `summary`.
