# 3-finger screenshot blanked the gallery and haptic strength felt identical

- **Releases:** up to 1.2.32 (pinch blanking pre-existing; haptic strength 1.2.27 to 1.2.32). Reported by the user.
- **Effect:**
  - Taking a 3-finger swipe-down screenshot on the Library or an Album screen made the entire grid disappear permanently (blank white/black screen with only the floating bars visible).
  - Changing Settings → Haptic strength (`Soft` · `Light` · `Medium` · `Firm`) produced no noticeable difference on Android.

## Causes

1. **Pinch activating on 3+ fingers + unguarded rAF race:** `claim` in `use-card-zoom.ts` and `use-grid.ts` activated pinch on `numberOfTouches >= 2` (so a 3-finger system screenshot activated pinch) and did not handle `onTouchesCancel`. When Android cancelled the touch stream to take the screenshot, `uncover()` started animating `listShown.value = 1`, and on the very next frame `CardMorph`'s queued `requestAnimationFrame(morph.onShown)` ran `listShown.value = 0`, cancelling `uncover()` and leaving the list stuck at `opacity: 0`.
2. **`expo-haptics` Android waveforms:** `expo-haptics` maps `Soft`, `Light`, and `Selection` to the exact same `50 ms @ 30/255` vibration waveform on Android, and `Medium` and `Rigid` to the exact same `43 ms @ 50/255` waveform.

## Why nothing caught it

- No test modeled interrupted pinch / cancel / late-rAF event orders, and `expo-haptics` was trusted without checking its Android `HapticsTypes.kt` implementation on hardware.

## Fix

- Changed pinch `claim` in `apps/mobile/src/gallery/use-card-zoom.ts` and `apps/mobile/src/gallery/use-grid.ts` to activate strictly on `numberOfTouches === 2`, deactivate when `> 2` or on `onTouchesCancel`, guard `beginLive`/`beginPinch` against `!pinchOn.value`, and guard `CardMorph`'s `onShown` with an `uncovering` ref + morph id check.
- Added native `performHaptic(feel)` in `GrabberxSystemModule.kt` using Android `VibrationEffect.Composition` primitives (`PRIMITIVE_LOW_TICK`, `PRIMITIVE_TICK`, `PRIMITIVE_CLICK`) with distinct full-range `createOneShot` amplitude fallback, wired first in `apps/mobile/src/state/haptics.ts`.

## Prevention

- Pinch-to-zoom gestures must claim strictly `numberOfTouches === 2`, release on `> 2` and `onTouchesCancel`, and guard any async frame callback that hides content against an `uncovering` flag.
- Guarded by the pinch-lifecycle property test and native-haptic check in `apps/mobile/viewer-and-gestures.test.mjs`.
