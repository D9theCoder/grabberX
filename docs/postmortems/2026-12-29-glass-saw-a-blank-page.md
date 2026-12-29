# Glass over photos was solid white

**What happened.** In Liquid Glass on the PC the bars over an account, New, an album, Favorites and Find posts looked like white plates. No photo showed through
them, in any type of glass. Reported by the user.

**Cause.** Three things, each enough to spoil it:

1. The kit pictures the page behind its glass and leaves out a box that lies outside the glass, with all in it. The grid's sections had no height, as their tiles are
   placed against the grid, so the glass saw an empty page.
2. A fade in the colour of the page lay under every toolbar, over the photos.
3. **Follow Windows' transparency** was on by default, and makes glass nearly solid while Windows' Transparency effects are off. Many turn those off for Windows alone.

**Why nothing caught it.** The tests asked whether glass is drawn, not what it shows. The pictures looked at were of pages at their top, with nothing under the bar.

**Fix.** The sections have no box (`contents`), the fade is gone, and following Windows is off unless chosen. An "on" saved before that is not taken over.

**Prevention.** `look.spec`: nothing is drawn under a toolbar, and no box without height lies round the grid's tiles. `look.property`: the setting starts off.
Photograph glass scrolled over colourful pictures, never only at the top of a page.
