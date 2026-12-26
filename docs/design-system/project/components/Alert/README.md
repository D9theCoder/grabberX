# Alert

A small centered question over a dimmed page, before something is removed or stopped.

- The title is the question; one or two sentences say what goes, what stays and whether it can be undone.
- Cancel left, the action right in `danger`, named after what it does. Esc cancels; a click beside it does not.
- While the action runs, its button shows the spinner (`busy`).
- On the phone the same question is a bottom sheet in Classic.
- Provide: `title`, `confirmLabel`, `children`, `onCancel`, `onConfirm`; in the app also `open` and `busy`.
