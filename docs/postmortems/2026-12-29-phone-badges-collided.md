# Badges on the phone ran into each other

- **Releases:** up to 1.2.36. Reported by the user.
- **Effect:** on small tiles the marks at the bottom lay over each other, words sat a little too low in their badge, and on covers New and Paused crossed the
  rounded corner or touched.

## Cause

Each screen placed its own badges with fixed distances. They fit the tile they were made on, and not five in a row, a long video's
length, or Material's larger corners. Android also adds room above letters unless told not to, which moved words off the centre.

## Why nothing caught it

No test knew a badge's size, and the pictures of the screens show a few files at the usual size.

## Fix

`core/badges.ts` decides which marks fit and where, from the tile's size and the corner of each look. `BadgeWord` draws words in the middle.

## Prevention

- `badges.property.test.ts`: every width, number of columns, look and set of marks.
- A new mark goes through `badges.ts`, never straight onto a tile.
