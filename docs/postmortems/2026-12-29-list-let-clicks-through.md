# A list in a toolbar let every click through

**What happened.** In Liquid Glass on the PC, the lists for the order and the covers per row in the Library opened, but no choice in them could be
clicked: the click went to the page behind. Reported by the user, in a build installed on their PC before any release.

**Cause.** Toolbars got `pointer-events: none`, so that the page can be used between their buttons, and only `[data-glass-host]` got the mouse back. The kit
draws its lists and menus over the page, but keeps them inside the toolbar in the document, so they inherited it.

**Why nothing caught it.** The tests checked how a toolbar's list looks, or opened the painted list, which hangs from the body. None clicked a choice in the glass list of a toolbar.

**Fix.** `[data-glass-popup]` in a toolbar takes the mouse too.

**Prevention.** `look.spec`: every control of a toolbar takes the mouse, and so does every choice of a list or menu opened from it.
