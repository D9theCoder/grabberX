# Handoff: LSFG 3.1 Video Interpolation (Desktop + Android, BYO `Lossless.dll`)

> History. What was built is in ADR-25, and LSFG 4 beside 3.1 in ADR-50 of `docs/ARCHITECTURE.md`.

## Goal

Add an opt-in **Lossless Scaling Frame Generation (LSFG 3.1)** engine to **grabberX** for both **Windows Desktop** and **Android Mobile**, using the user's own locally installed `Lossless.dll` without training or shipping any model weights.

Target outcome:
- **Visual quality:** LSFG 3.1 neural optical-flow + synthesis quality (dramatically fewer halos, warping, and occlusion artifacts than `open-svpflow`).
- **Performance:** Real-time playback on Windows PC (live stream + saved copies) and flagship Android (e.g. iQOO 12 / Snapdragon 8 Gen 3, 120 Hz), with the golden rule that Smooth motion ON must **never** play worse than OFF.

---

## Local Environment & Constraints

- **Repo:** `D:\Photos\p\scrapper` (read `AGENTS.md`, `docs/ARCHITECTURE.md` ADR-23/24, `docs/DESIGN-RULES.md`, and `docs/PACKAGING.md` first).
- **User's installed Lossless Scaling (verified present):**
  - Folder: `C:\Program Files\Lossless Scaling`
  - Shader/weight library: `C:\Program Files\Lossless Scaling\Lossless.dll` (5,435,904 bytes)
- **Test phone:** iQOO 12 (Snapdragon 8 Gen 3, Adreno 750, Vulkan 1.3 + FP16, 120 Hz), connected via USB (`%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`).
  - **Privacy rule:** The phone holds private media. Never take screenshots, dump UI hierarchy, or open user media files.
  - **Install rule:** Never uninstall the app. Use `adb install -r mobile\dist\grabberX.apk` and ask the user to unlock/allow the prompt.

### Non-Negotiable Legal & Licensing Boundaries

1. **Zero bundled proprietary assets:** Never commit, vendor, or package `Lossless.dll`, extracted DXBC blobs, translated SPIR-V shaders, or weights in git, `build/`, or release installers. Everything must be loaded at runtime from the user's own local installation.
2. **Reference license hygiene:** `lsfg-vk` **v1.x** was released under **MIT**, whereas **v2.x** changed to **CC BY-NC-ND 4.0** (no derivatives). Do **not** copy code from `lsfg-vk` v2.x. Only reference MIT-licensed v1.x concepts/code (with attribution) or implement a clean-room loader against the user's local `Lossless.dll`.
3. **Unpair cleanup:** Any translated shaders/cache stored on a paired phone must live in app-private storage and be deleted on unpair (`forgetPreparedMedia` in `mobile/src/state/media-ready.ts`).

---

## Architectural Design

LSFG 3.1's logic inside `Lossless.dll` is not x86 CPU code — it consists of compiled **DX11 compute shaders (DXBC)** and embedded FP16 weights stored as PE resources. That makes a shared shader-graph design viable across both Windows and Android.

### Key Settings (shared in `src/lib/interpolation.ts`)

Add `"lsfg"` to `ENGINES` / `ALGORITHM_CHOICES` with minimal, plain-language options:
- `lsfgPerformance`: `boolean` (default `false` on PC, `true` on phone) — maps to LSFG Performance mode.
- `lsfgFlowScale`: `number` (`0.25`–`1.0`, default `0.75` on PC, `0.5` on phone) — optical-flow resolution scale; primary speed/quality dial.
- `lsfgDllPath`: `string` (PC-only setting or auto-detected, **excluded** from `baseOf` cache hash and never sent to phones). Auto-detect order: configured path → `C:\Program Files\Lossless Scaling\Lossless.dll` → standard Steam library path (`Steam\steamapps\common\Lossless Scaling\Lossless.dll`).

Remember:
- `src/lib/interpolation.ts` is imported by both Next.js and Expo (`mobile/`), so keep it free of DOM and Node APIs.
- Update `baseOf` in `src/server/smooth/request.ts` to hash `(lsfgDllFingerprint, lsfgPerformance, lsfgFlowScale)` whenever `engine === "lsfg"`, so saved copies invalidate if settings or the installed DLL version change.

---

## Phased Implementation Plan

### Phase 0: Feasibility Gate & Benchmarks (MUST PASS BEFORE UI/INTEGRATION)

Do not wire app UI until both standalone proofs pass.

#### Gate 0A — Windows PC Standalone Proof (`scripts/lsfg/` or scratch crate)
1. Parse PE resources of `C:\Program Files\Lossless Scaling\Lossless.dll`, identify LSFG 3.1 shader/resource IDs and version signature (fail cleanly with an actionable error if the user's DLL is an unsupported version).
2. Execute the LSFG 3.1 pass graph on two test frames `(A, B, t)` → `Out`:
   - **Recommended on Windows:** Direct **D3D11 compute** (runs DXBC natively, zero shader translation risk) — *or* **Vulkan** via DXBC→SPIR-V (e.g. `dxbc-spirv`) if maximizing code sharing with Android.
3. Verify output correctness on synthetic motion + a sample clip (no black/NaN/swapped-channel/shifted-UV artifacts; inspect mid-frame `t=0.25, 0.5, 0.75`).
4. Measure throughput at 1080p (`flowScale = 1.0, 0.75, 0.5`, `performance = false/true`).

#### Gate 0B — Android Standalone Vulkan Proof (iQOO 12 / Adreno 750)
1. Translate the user's `Lossless.dll` DXBC compute shaders to SPIR-V (on PC or on-device) targeting Vulkan 1.3 + `VK_KHR_shader_float16_int8` + `VK_KHR_16bit_storage`.
2. Build a standalone `aarch64-linux-android` Vulkan CLI, push to `/data/local/tmp/lsfg/` alongside the translated shaders (never into the repo), and run on the iQOO 12.
3. Verify **all three criteria**:
   - **Compilation:** Every LSFG 3.1 compute shader compiles cleanly on Adreno 750's Vulkan compiler (watch for storage image formats like `R16G16B16A16_SFLOAT`, subgroup ops, and FP16 precision quirks).
   - **Fidelity:** Output matches PC reference within FP16 tolerance (PSNR > 45 dB vs PC D3D11/Vulkan output).
   - **Speed at 1080×1920:**
     - Target **≤ 12 ms/frame** (≥ 83 fps) for 60→120 fps (`flowScale = 0.5`, `performance = true`).
     - Target **≤ 9 ms/frame** (≥ 110 fps) for 30→120 fps.
     - Check sustained speed after 30–60 s (thermal throttling check).

#### Go / No-Go Decision After Phase 0
- **Both 0A & 0B pass:** Proceed to Phase 1 (PC) and Phase 2 (Android).
- **0A passes, 0B blocked by Adreno driver or > 20 ms/frame:** Ship Phase 1 (PC live + PC saved copies, which the phone can already browse and stream via `/m/api/smooth`!) and consider `rife-ncnn-vulkan` (`4.25.lite`) for native on-device Android neural VFI instead.

---

### Phase 0 results (2026-12-14): both gates pass

What exists, in `scripts/lsfg/`:

- `src/plan.rs`: the pass graph, for any graphics API. It follows lsfg-vk 1.0.0 (MIT, `LICENSE.lsfg-vk.txt`).
- `src/main.rs`: `grabberx-lsfg`, the PC helper. Direct3D 11 runs the DLL's shaders as they are, with the same
  ffmpeg pipes as `grabberx-smooth`, any output rate, scene-cut passthrough and `--gpu-time`.
- `src/bin/lsfg-vk-bench.rs` (feature `vulkan`): the Vulkan proof, for PC and phone.
- `translate/translate.cpp`: DXBC to SPIR-V with [dxbc-spirv](https://github.com/doitsujin/dxbc-spirv) (MIT).
  It is built by hand with MSVC so far; a build script is still to be written.

Found on the way:

- The DLL's LSFG 3.1 shaders are resources 255-302 (performance ones from 280). Their binding counts match the
  plan exactly, and the helper refuses a DLL where they don't.
- Adreno reads dxbc-spirv's `LocalSizeId` as one row high and draws only the top of the picture. The translator
  writes the group size out as `LocalSize`.
- Adreno cannot keep denormals: translate with `--flush-only`. On the PC this changes no pixel.
- Only LSFG 3.1 can be offered: no MIT source describes the older versions' passes.
- The laptop exposes no second real card, so a GPU choice has nothing to choose.

Gate 0A, quality on two 1080p Big Buck Bunny segments, 30 fps redrawn to 60 and scored against the real frames
(VMAF clip A / clip B):

| Flow scale | 25% | 40% | 50% | 60% | 70% | 80% | 90% | 100% |
|---|---|---|---|---|---|---|---|---|
| Quality | 94.4/76.3 | 95.0/87.3 | 95.2/90.2 | 95.4/95.3 | 95.5/96.3 | 95.6/98.0 | 95.6/98.6 | 95.7/98.9 |
| Performance | 94.4/76.5 | 95.0/87.4 | 95.2/88.4 | 95.3/87.3 | 95.4/93.5 | 95.5/97.9 | 95.5/96.2 | 95.6/96.4 |

| Mode | LSFG 100% quality | LSFG 75% performance | open-svpflow Best |
|---|---|---|---|
| Fixed x2 | 95.7/98.9 | 95.5/96.0 | 95.4/99.6 |
| Fixed x3 | 94.3/95.6 | 94.1/93.2 | 94.0/95.3 |
| Fixed x4 | 93.3/94.4 | 93.1/92.9 | 93.0/93.5 |
| Fixed x5 | 92.5/93.8 | 92.3/93.0 | 92.2/92.3 |
| Fixed x6 | 91.7/92.3 | 91.5/91.5 | 91.4/90.4 |
| Adaptive 20→30 | 94.8/99.2 | 94.6/97.2 | 94.4/99.1 |
| Adaptive 12→20 | 93.3/99.3 | 93.1/99.0 | 93.0/98.5 |

For scale, blending neighbours scores PSNR 43.5/34.3 dB and repeating frames 39.6/30.2 dB where LSFG scores
46.6/45.7 dB. HDR support on SDR video only lowers the score. On this material LSFG is **not** the large step over
open-svpflow Best that the goal assumed: level at x2, a little ahead from x4 up. These are animation clips with
moderate motion; hard occlusions on camera footage are not measured yet.

Speed on the RTX 4060 Laptop at 1080p (card time): 1.4 ms per source frame and 2.2 ms per drawn frame at flow
100% quality, 0.6-1.0 ms in performance mode. End to end through the pipes, 30→165 runs about 5x real time, 30→240
just over 1x, and 30→300 and above do not keep up.

Gate 0B, iQOO 12 (Adreno 750), 1920x1080, all 26 shaders compile (about 6 s the first time). Frames match the
PC's at 51-60 dB PSNR (needed: 45).

| Flow scale | 100% | 75% | 50% | 25% |
|---|---|---|---|---|
| Quality: ms per source / drawn | 6.0 / 8.8 | 3.7 / 5.7 | 3.0 / 5.2 | 1.0 / 1.9 |
| Performance: ms per source / drawn | 3.4 / 3.4 | 2.3 / 2.4 | 1.4 / 1.5 | 0.6 / 1.2 |

Over 90 s of 30→120, flow 50% performance held 1.8 ms per drawn frame. Flow 100% quality drifted from 8.8 to
10.1 ms, which with its source pass is about 35 ms per 33 ms of video: too slow for 30→120, fine for 30→60.
Card time only: the GL-Vulkan hand-over of Phase 2 is not in these numbers.

---

### Phase 1: Windows Desktop Integration

Mirror the existing `grabberx-smooth` (`scripts/svpflow/smooth/`) design:

1. **Native helper (`grabberx-lsfg.exe`, built into `build/lsfg/bin`, packaged via `GATHER_LSFG` if shipped):**
   - Spawns `ffmpeg` decode and `ffmpeg` encode directly — **never pipe raw frames through Node**.
   - Supports arbitrary fractional target rates (`t ∈ (0, 1)`), scene-cut passthrough, `matchSpeed`, and both live fragmented-MP4 streaming and saved-file progress reporting (`stage …` / `progress done total` on stderr, matching `src/server/smooth/render.ts`).
   - Takes `--dll <path>`, `--flow-scale <f>`, `--performance <0|1>`, input/output dimensions and rates.
   - Optional fast path: keep decoded/encoded frames on GPU via D3D11VA/NVENC interop if raw-pipe overhead matters at 1440p/4K; start with raw YUV420P pipe + GPU YUV↔RGBA shaders (same proven contract as `grabberx-smooth`).
2. **Server wiring:**
   - `src/server/smooth/stream.ts`: add `lsfgToolsDir()` / `lsfgDllPath()` detection and live stream spawning alongside `svpflow`.
   - `src/server/smooth/render.ts` & `src/server/smooth/jobs.ts`: add `renderLsfg(...)` so users can also save LSFG-interpolated MP4 copies into `smooth-cache/` (which automatically makes them playable on paired phones via `GET /m/api/smooth`!).
   - `src/server/smooth/request.ts`: allow `followsSpeed = (engine === "svpflow" || engine === "lsfg") && matchSpeed`; update `baseOf`.
   - `src/server/env.ts` & `docs/PACKAGING.md`: wire `GATHER_LSFG` for packaged builds (never `process.cwd()` fallback in packaged mode).
3. **Desktop UI (`docs/DESIGN-RULES.md` applies):**
   - `src/components/algorithm-picker.tsx`: add **Lossless Scaling (LSFG 3.1)** to the player picker when `Lossless.dll` is found (or show unavailable hint pointing to Settings).
   - `src/components/smooth-settings-form.tsx`: add LSFG settings group (detected DLL status / path field, Performance mode switch, Flow scale slider/select).

---

### Phase 2: Android Mobile Integration (`mobile/modules/smooth-motion`)

#### Critical Pipeline Difference from `open-svpflow`
`open-svpflow` on Android currently does `PACK_SHADER` → `glReadPixels` → CPU NEON → OpenCL → `glTexSubImage2D`. **Do not repeat that for LSFG.** LSFG must stay **100% GPU-resident**:

1. **Zero-copy Media3 GLES ↔ Vulkan interop:**
   - Create an `LsfgShaderProgram` (sibling to `SmoothShaderProgram.kt`, selected by engine in `SmoothEffect`).
   - Allocate a small ring of `AHardwareBuffer`s (`AHARDWAREBUFFER_FORMAT_R8G8B8A8_UNORM`, usage `GPU_SAMPLED_IMAGE | GPU_COLOR_OUTPUT`).
   - Import each `AHardwareBuffer` into **GLES** (via `eglCreateImageKHR(EGL_NATIVE_BUFFER_ANDROID)` + `glEGLImageTargetTexture2DOES`) for ExoPlayer input/output copies, and into **Vulkan** (via `VK_ANDROID_external_memory_android_hardware_buffer`) for LSFG compute dispatch.
   - Synchronize GLES ↔ Vulkan with `EGL_ANDROID_native_fence_sync` / `VK_KHR_external_semaphore_fd` (no `glFinish` stalls, no CPU readback!).
2. **Reuse all proven playback invariants from `SmoothShaderProgram.kt`:**
   - **`SmoothGate` (`setSmoothActive`):** Only the visible `ViewerVideo` player allocates Vulkan pipelines/buffers or dispatches compute. Preloaded neighbours stay zero-cost passthrough while still warming `RateMeter`.
   - **Non-blocking `emit`:** Never block ExoPlayer's GL thread waiting for a late Vulkan fence. Use a tiny display-buffer-aware grace wait (0–4 ms); if a between-frame misses, skip it so playback stays locked at native 60/30 fps.
   - **Adaptive step-down ladder (no lag on any video or thermal state):**
     - Tier 0: user's `(flowScale, performance)`.
     - Tier 1: `performance = true`, `flowScale = min(flowScale, 0.5)`.
     - Tier 2: `performance = true`, `flowScale = 0.35`.
     - Tier 3: `stride *= 2` if `canThin` (e.g. 30→120 down to 30→60), else clean passthrough.
   - **Warmup guard:** Don't judge adaptive misses during initial Vulkan pipeline compilation (`WARM_NS`).
   - **Monotonic timestamps & clean seek/flush/release:** Drain source ticks cleanly on tier swaps; destroy Vulkan swap/buffers and `AHardwareBuffer`s in `release()`.
3. **Delivering the user's own LSFG shaders to the phone:**
   - **Paired PC sync (best UX):** PC parses its local `Lossless.dll`, translates DXBC → SPIR-V locally, and exposes a session-protected route `GET /m/api/smooth/lsfg` (must be added to `classifyRoute` and `src/server/mobile/gateway.test.ts`). Phone fetches it once into `filesDir/lsfg/` (keyed by DLL hash), uses it offline too, and deletes it on unpair (`forgetPreparedMedia`).
   - **Manual local import (optional):** Let the user pick `Lossless.dll` via Android's document picker if they want phone-only setup without a PC.
4. **Mobile UI:**
   - `mobile/src/settings/smooth-settings.tsx`: add engine choice (`open-svpflow` vs `LSFG 3.1`, shown when LSFG bundle is available on PC or phone), Performance toggle, and Flow scale control.
   - `mobile/src/gallery/viewer.tsx`: allow switching engine/method cleanly and draining `videoPlayers` on change.

---

## Verification Checklist

1. **PC automated checks:**
   - `npm run typecheck`
   - `npm --prefix mobile run typecheck`
   - `npm test` (add unit tests for `interpolation.ts` LSFG schema/options, `request.ts` `baseOf` cache keys, and `gateway.test.ts` route allowlist if adding `/m/api/smooth/lsfg`).
   - `npm run lint` (verify import boundaries: `src/lib` untouched by server/DOM imports).
   - `npm run test:e2e` (verify Settings & Library pages render with zero `pageerror`).
2. **PC manual verification:**
   - Live playback on 1080p 30→60/120 and 60→120 videos + slow-motion `matchSpeed`.
   - Saved copy creation in Settings → Processed videos, verifying cache hit on replay and clean cancellation.
   - Graceful error/fallback when `Lossless.dll` is absent or invalid.
3. **Android device verification (iQOO 12):**
   - `pwsh -NoProfile -File mobile/scripts/build-apk.ps1`
   - Ask user to unlock phone → `adb install -r mobile\dist\grabberX.apk`
   - Verify on 1080p 30→120 and 60→120 videos:
     - Only 1 active engine per video (no preloaded neighbour contention).
     - Steady 120 fps (`miss 0`, GL wait `0.0 ms`), clean seek/swipe/loop, no visual artifacts, no memory leak across 20+ video swipes.
     - Verify clean fallback when unpairing or disabling LSFG.
   - Strip any temporary timing logs before final build.

---

## Key Files Reference

- Shared settings: `src/lib/interpolation.ts`, `src/lib/interpolation.test.ts`
- PC smooth pipeline: `src/server/smooth/{stream,request,render,jobs,cache,settings}.ts`, `scripts/svpflow/smooth/src/main.rs`
- PC UI: `src/components/smooth-settings-form.tsx`, `src/components/algorithm-picker.tsx`
- Mobile gateway: `src/server/mobile/{gateway,hooks}.ts`, `src/server/mobile/gateway.test.ts`
- Mobile smooth native module: `mobile/modules/smooth-motion/index.ts`, `mobile/modules/smooth-motion/android/src/main/java/expo/modules/grabberxsmooth/{GrabberxSmoothModule,SmoothShaderProgram,SmoothNative}.kt`
- Mobile player & settings: `mobile/src/state/{smooth,media-ready}.ts`, `mobile/src/gallery/viewer.tsx`, `mobile/src/settings/smooth-settings.tsx`
