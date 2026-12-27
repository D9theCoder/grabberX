# Viewer menus rendered under player controls and Media Info closed itself

- **Releases:** 1.2.27 to 1.2.33. Reported by the user.
- **Effect:**
  - Opening the viewer's `⋯` menu drew the video player controls on top of the menu; opening the Details sheet drew the filmstrip thumbnails across the `File` row.
  - Pressing Media Info (`i`) opened the Details sheet and then closed it by itself ~250 ms later.

## Causes

1. **Stray `zIndex: 2` on portal children:** `headerOverlay` and `bottomOverlay` in `apps/mobile/src/gallery/viewer.tsx` set `zIndex: 2` (the only `zIndex` values in the mobile app), while `PortalHost` (`apps/mobile/src/ui/portal.tsx`) wrapped each portal slot in a plain `<View>` without `collapsable={false}`. On Android Fabric, view flattening collapsed the wrapper views so `bottomOverlay`'s `zIndex: 2` floated above sibling `<Menu>` portals (default `zIndex: 0`) and above the inline Details `<Sheet>`.
2. **RNGH transparent ViewGroup touch passthrough:** moving the viewer to a full-bleed Apple Photos layout placed the stage's `<GestureDetector>` (`StyleSheet.absoluteFill`) directly behind `headerOverlay` and `bottomOverlay`. On Android, `react-native-gesture-handler`'s `shouldHandlerlessViewBecomeTouchTarget` treats any handlerless `ViewGroup` with `background == null` as transparent and keeps walking through to sibling `GestureDetector`s beneath it. Tapping `i` (`Details`) fired `Pressable.onPress` (`setDetails(true)`) at `t = 0 ms`, and 250 ms later (`doubleTap.maxDelay`) the leaked touch on the stage fired `onTap()` → `setDetails(false)`, slamming the sheet shut. (It was masked on videos until 1.2.33 changed single-tap on video from play/pause to hide-bars/close-details.)

## Why nothing caught it

- Neither view flattening across portals nor Android RNGH's `View.getBackground() != null` hit-test rule runs in Vitest/jsdom.

## Fix

- Removed `zIndex: 2` from `headerOverlay` and `bottomOverlay` in `apps/mobile/src/gallery/viewer.tsx` (they already follow the stage in child order) and added `collapsable={false}` to each portal layer in `apps/mobile/src/ui/portal.tsx`.
- Added `catchTouch: { backgroundColor: "rgba(0,0,0,0.004)" }` to `headerOverlay`, `videoControls`, `filmstrip`, and `toolbar` in `apps/mobile/src/gallery/viewer.tsx`, and had `onTap` dismiss `details` without hiding the toolbar when the user taps the photo above the sheet.

## Prevention

- Never use `zIndex` inside a `Portal` to order siblings; rely on tree order, and keep `collapsable={false}` on `PortalHost` slots.
- Every floating chrome container placed over a full-bleed `GestureDetector` must carry a non-null `backgroundColor` (`catchTouch`) so Android RNGH stops at the chrome.
- Guarded by `apps/mobile/viewer-and-gestures.test.mjs`.
