# A list opened behind its dialog

- **Releases:** 1.2.37, and earlier ones with the same kit. Only the Liquid Glass look on the PC.
- **Effect:** in "Set account of …" the list of sites opened under the dialog. Only the part that stuck out below it could be seen, and it couldn't be used. The tips behind an ⓘ in a dialog had the same fault, in Classic too.

## Cause

The kit shows a dialog in the browser's top layer, which is above everything else on the page. Our lists and tips are put at the end of the page's body with a z-index of 60 or 50, against 56 for the dialog. In the top layer a z-index says nothing, so they were under it.

In Classic a z-index does count, and there the tip's 50 was simply lower than the dialog's 56. It is 60 now, as the list's is.

## Why nothing caught it

The z-index numbers look right. `look.spec` opens a list on a page and a dialog by itself, but never a list in a dialog.

## Fix

`PaneDialog` has a place for them inside itself (`usePane` in `components/ui/glass.tsx`), and `Select`, `InfoTip` and the account suggestions go there.

## Prevention

- `look.spec`: a list and a tip that open in a dialog are the topmost thing where they are, in every look.
- Anything new with a `Portal` that can open in a dialog takes `container={usePane()}`.
