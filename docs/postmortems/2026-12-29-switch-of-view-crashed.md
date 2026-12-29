# Grid and List crashed the phone app, and its glass drew the whole page

- **Releases:** none. One build was installed on the user's phone for two minutes, then the last release was put back. Reported by the user.
- **Effect:** the app closed when Grid or List was pressed in the first seconds after a start. The app also ran below 120 frames a second.

## Causes

1. The view that isn't shown is built once the app is idle. When the user changes view sooner, that plan is called off, and the code did so with `cancelIdleCallback(0)`
   for a plan that was not made yet. A browser ignores that. React Native takes only the object it handed out, and ends the app.
2. A covered view is held by a native view of our own (`KeptScreenView`). `PageBands` records only the rows behind the glass, but only in holders it knows. It did not
   know this one, so it drew the whole Library for each strip of glass in every frame. Found by reading the code; the frame rate of the phone was not measured.

## Why nothing caught it

The type of `requestIdleCallback` is a number, as in a browser. The tests on the emulator look at the screen before each press, which takes longer than the two and a half
seconds in which it could crash. The frame rate was measured for a change of tabs only, in Classic, where there is no glass.

## Fix

- `whenIdle` (`apps/mobile/src/core/idle.ts`) calls off only what was planned.
- `PageBands` looks into a view made from `ExpoView`, as long as that view draws nothing itself.

## Prevention

- `idle.property.test.ts`: such work can be called off at any time, with handles as React Native has them.
- `glass-layers.test.mjs`: the holder of a screen is of a kind the glass looks into.
- `npm run test:e2e -w apps/mobile`: "Quick changes of Grid and List from the start" presses without looking, and "Cost of a scroll through the Library" times the glass.
