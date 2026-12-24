# Liquid Glass dialogs that showed the page through their words

- **Releases:** none. It was in the code after 1.2.23, and Kevin saw it in his own build. It is here because the project had already learned this once.
- **Effect:** in Liquid Glass the covers of the Library shone through Rename, Set account, Update settings and every other dialog. A thick second scrollbar stood at the edge, also where nothing had to scroll.

## Cause

Dialogs had no glass, and the request was to give them some. The kit's see-through pane (`GlassDialogContent`) was put in place of the solid one, when what was wanted was glass controls on a solid dialog.

The scrollbar came with it. The kit's pane never scrolls, so a part inside it was made to. The shadow round a glass button reaches 24 px past the button, and that counted as something to scroll to. In "Accounts to sync" this part scrolled round a list that scrolls by itself.

## Why nothing caught it

- ADR-20 said why dialogs were solid: "whose glass let the page show through the words". A lint rule and a line in `AGENTS.md` said the same. All three were changed to fit the new code instead of being asked why they were there.
- `look.spec` would have failed: it checks that nothing shows through. The browser tests couldn't start on this PC (no Chromium for Playwright), and the work was handed over without them and without a picture.
- The first fix of the double scrollbar was a guess from the code. Nobody had seen the fault happen.

## Fix

`PaneDialog` has solid ground under its content, which Settings → Glass can't thin. The buttons, fields and tabs in it are glass, in every dialog the same. The part that scrolls clips the shadows, and with `listScrolls` only the list scrolls.

## Prevention

- `look.spec`: the ground of a dialog is as solid as the right-click menu's.
- `drive.spec`: in a low window the list is the only thing that scrolls, and Save stays in sight, in every look.
- Before a rule in the docs, the lint config or a test is changed to fit new code, read why it is there.
- A change that can be seen is looked at (a picture from the browser tests) before it is called done. If that can't be done, get what is missing first: `npx playwright install chromium`.
