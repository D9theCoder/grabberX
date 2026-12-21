# The cover faded out instead of flying into its album

- **Releases:** 1.1.42 to 1.2.8, by the history of the line at fault. No older APK was tried. Fixed in 1.2.10, and
  confirmed on a phone.
- **Effect:** with the **Zoom** transition, the cover's copy stayed where it was and faded out while the album changed
  behind it. Going back didn't fly either.

## Cause

`use-album-flight.ts` decided whether the album flies by reading `navigation.getState()` while the album was first
drawn. The router says that state can be stale during a render, and it was: the stack did not hold the album yet. The
answer was always "not opened from the Library", so nobody took the flying copy over, and it gave up after its time limit.

## Why nothing caught it

- The tests covered where the copy flies, not who decides that it flies.
- Nothing fails: a copy that is not taken over fades out on purpose, so a slow album doesn't leave it on screen.

## Fix

- A cover that flew in says so itself (`takeOpen`), and the stack is asked only once the album is in place.

## Prevention

- Never read `navigation.getState()` or `canGoBack()` while rendering. Read them in an effect or an event.
- `use-album-flight.test.ts` runs the hook with a stack that is one step behind, as the real one is. It fails on the
  old code.
