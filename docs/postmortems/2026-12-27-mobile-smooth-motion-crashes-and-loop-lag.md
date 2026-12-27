# Smooth motion crashes and 1-second loop lag on Android

- **Releases:** 1.2.27 to 1.2.33. Reported by the user.
- **Effect:**
  - Playing or toggling smooth motion on Android crashed the app.
  - Even after the crashes were fixed, the first ~1 second of every on-phone smoothed video — and the first ~1 second of every loop wrap-around — played choppy at native FPS before smoothing out.

## Causes

1. **Cross-player GPU handles & EGL context switching:** `EngineCache` parked open Vulkan/LSFG and open-svpflow handles across players, and `LiveRecorder` switched EGL surfaces inside Media3's GL thread, which crashes Android GPU drivers.
2. **Released `VideoPlayer` SharedObject on toggle:** toggling Smooth Motion changed `smoothKey` on `<ViewerVideo key={smoothKey} />`, so `ViewerVideo`'s `useLayoutEffect` cleanup synchronously called `oldPlayer.release()`. On the same commit, `Viewer` still passed `clip.player` (only keyed by `file.id`, not `smoothKey`) to effects and controls, throwing a native `ArgumentCastException` on the dead SharedObject.
3. **GLES 3.0 PBO readback:** `SmoothShaderProgram` tried async PBO `glReadPixels(..., 0)` + `glMapBufferRange`, which is driver-dependent on Android GPUs.
4. **Burst-drain starvation on start, seek, and every loop:** after `flush()` clears the 8-slot `used` output queue, ExoPlayer's hardware decoder blasts the first ~10–20 source frames in a ~5 ms burst instead of at real-time 30 fps pacing. `SmoothingProgram.pump()` checks `neededSource` by frame index, not wall-clock time, so `emit()` polled Vulkan/workers 1 ms after submission (0 ms grace on LSFG, 1 ms on open-svpflow), saw `!ready()`, and dropped 100% of between-frames — packing the downstream queue with 15–30 raw 30 fps source frames (~0.5–1.0 s of choppy video) on every single loop.
5. **Cold-open passthrough:** while a warm-cache engine opened asynchronously (~30–120 ms), raw frames flew through untouched; non-exact container rates (e.g. `29.8 fps`) also failed `RateMeter.commonOrNull` and waited 6 frames before even starting the engine.

## Why nothing caught it

- Unit tests run on Node/JVM without an Android GPU, EGL context, MediaCodec decoder burst, or real `expo-video` `SharedObject` lifecycle.
- Three large native/UI branches were merged before testing a release APK on a real phone.

## Fix

- Removed cross-player `EngineCache` parking, disabled `LiveRecorder` EGL surface teeing, removed GLES 3.0 PBO readback in `SmoothShaderProgram.kt`, and wrapped `GrabberxSmoothModule.attach()`'s posted setup in `runCatching`.
- Keyed `clip` in `apps/mobile/src/gallery/viewer.tsx` by `{ id, key: smoothKey, player }` so nothing can touch a released `VideoPlayer` across a `smoothKey` remount.
- Added a bounded burst wait (`BURST_FRAMES = 8`, `BURST_WAIT_NS = 25 ms`, plus steady-state grace when `outstanding >= 2`) in `LsfgShaderProgram.emit()` and `SmoothShaderProgram.emit()` so smooth outputs fill `OUTPUTS` and throttle the decoder from frame 1 on both first play and every loop.
- Added a one-time bounded frame-0 hold (`WARM_OPEN_WAIT_MS = 220 ms`) only when the shader cache is already warm on disk / in-process.
- Updated `GrabberxSmoothModule` + `RateMeter` to accept valid `10..120 fps` container rates on frame 0 via `RateMeter.of(fps)` while letting measured gaps take over after 6 frames.

## Prevention

- Never switch EGL surfaces inside Media3's GL thread, never park EGL/Vulkan handles across players, and never rely on GLES 3.0 PBO readback on Android.
- Any state holding a native `SharedObject` (`VideoPlayer`) must be keyed by every React `key` that can unmount and release it.
- Guarded by `apps/mobile/viewer-and-gestures.test.mjs` (player key, no PBO readback, burst wait bounds) and `LiveCaptureAndCacheTest.kt` (`RateMeter` frame-0 lock + measured-gap override).
