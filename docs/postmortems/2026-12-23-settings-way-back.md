# Leaving Settings on the phone always ended in the Library

- **Releases:** the way back was added in 1.2.16 and never worked, up to 1.2.18.
- **Effect:** Settings opened from Favorites, History or any other tab, or from an album or a run in it, closed onto the
  Library. The place the person came from was still open in its own tab, but nothing said so.

## Cause

Settings was a screen of the Library's tab, so opening it changed the tab. To make up for that it listened for
`beforeRemove` and then went back to the first tab. `beforeRemove` is React Navigation's event. The router of Expo SDK 58
has its own copy of that library, and there the event is called `removed`. Listening for an event that doesn't exist is no
error, so the listener simply never ran.

## Why nothing caught it

- The type of the navigation object was written by hand for that one listener, so TypeScript had nothing to compare it with.
- No test knew where a push or a Back leads.

## Fix

- Settings and its pages are screens over the tabs (`src/app/(settings)`), not in one of them. The tabs don't change while
  it is open, so there is nothing to put back: header button, Android's Back and the back gesture all show what was under it.
- An album opened from Settings lies over it too, so it goes back to where it was opened.

## Prevention

- `way-back.property.test.mjs` moves the app's real screens with expo-router's own reducers (`app-routes.mjs`): from any
  place in any tab, whatever is opened in Settings, going back finds every screen as it was. It fails on the old code.
- Don't write a type of your own for a library's events. Don't move the person back after the fact: open a screen where
  leaving it can only lead back.
