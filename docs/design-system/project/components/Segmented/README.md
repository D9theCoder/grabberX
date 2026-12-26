# Segmented

Pick one option from a short set: the media type, the theme, the size of the thumbnails. A grey track holds the options and a raised `thumb` slides under the chosen one in 250 ms; arrow keys move it at once.

- Two to four options with one or two words each. A longer set (the site, a date range, a sort order) is a `Select`.
- Use `tag` for a quiet qualifier, `title` for a tooltip. `icon` stands in for the label in Liquid Glass and shadcn.
- Arrow keys move the choice and pass over options that are off; Tab enters and leaves the group.
- **One row from 640 px up.** Budget the width before adding an option: each is its label plus about 30 px. A ragged wrap (one option alone on a second row) is a defect that a test looks for; shorten labels or use a `Select` instead.
- Below that the control wraps rather than clip, as a guard only, and is 44px high to touch.
- Provide: `label` (accessible name), `options`, `value`/`onChange` or `defaultValue`, optional `size`.
