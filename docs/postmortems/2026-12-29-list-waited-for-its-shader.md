# The first list stopped the window for half a minute

**What happened.** In Liquid Glass on the PC, opening **Sort accounts** or **Covers per row** soon after the start could freeze the whole window. Measured with
an empty shader cache: 30 s, and 35 s when the list was opened 25 s after the page loaded. Later openings take a tenth of a second. The cache is empty on a new PC
and after every update of the graphics driver.

**Cause.** The kit draws a list that leaves its button with a shader program of its own (`FACE+FRAME+BLOB+LIT`). It is compiled beside the page, but the kit
asks for it outright when a list opens before it is done, and then the page waits for Direct3D.

**Why nothing caught it.** Every check ran with a warm cache, and CI has no graphics card, so there the kit's lists draw no glass at all.

**Fix.** The engine says whether a program is there (`compiled`, one of our changes to the kit). `Select` asks `isListGlassReady`
(`glass-tuning.tsx`) when it is pressed. Until then it opens the painted list, hung from the same button.

**Prevention.** `look.spec` opens both kinds of picker, by mouse and by key, with a list program that never gets ready. To measure it by hand, use a new browser
profile: the shader cache lies in the profile.
