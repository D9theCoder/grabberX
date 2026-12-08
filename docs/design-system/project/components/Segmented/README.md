# Segmented

Pick one option from a short set: the site, the media type, a date preset. A grey track holds the options and a raised `thumb` slides under the chosen one; arrow keys move it at once.

- Keep labels to one or two words. Use `tag` for a quiet qualifier ("beta") only on a short set; a long set moves the qualifier next to what it qualifies.
- Arrow keys move the choice; Tab enters and leaves the group.
- **One row from 640 px up.** Budget the width before adding an option: at md each option is its label plus 28 px, and a row leaves a control about 440 px at its narrowest. A ragged wrap (one option alone on a second row) is a defect; shorten labels, drop tags, or widen the section instead.
- **Phones:** pass `columns` (2–4) for a set that cannot fit 358 px; the options become an even grid with equal cells. Without `columns` the control still wraps rather than clip, as a guard only.
- One height at every size; 44px touch height on phones.
- Provide: `label` (accessible name), `options`, `value`/`onChange` or `defaultValue`, optional `size` and `columns`.
