# Notice

An inline message next to the thing it is about: a rate-limit wait, a failed run, a folder that mixes two sites. No box and no tinted fill: an icon and words.

- `warning` for waits and cautions, `danger` for failures, `info` for neutral context.
- Title says what happened; body says what to do. Add an `action` button when there is one obvious fix.
- A notice leaves by itself when its cause is gone, or has a close button (`onClose`). A closed one does not come back while nothing has changed.
- Danger notices are announced (`role="alert"`); the rest are polite.
- Provide: `tone`, `title` and/or `children`, optional `action`, `onClose`.
