# Status

The state of a run, as a word with a small glyph.

- Words: Queued, Running, Stopping, Done, Failed, Stopped, Interrupted. Sentence case, never uppercase, never inside a pill (shadcn's look has its own Badge for it).
- Only Failed takes color (`danger`). Done is `ink` with a check. Queued, Stopped and Interrupted are `ink-2`.
- Running and Stopping show the spinner. Put the account and elapsed time in `children`.
- 12px (`small`), weight 500.
- Provide: `state`, optional `children`.
