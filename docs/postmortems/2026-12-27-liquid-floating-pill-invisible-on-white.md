# Liquid mode selected tab pill vanished on white and Hybrid menus lost blur

- **Releases:** 1.2.27 to 1.2.32. Reported by the user.
- **Effect:**
  - In 1.2.27–1.2.29, Hybrid glass on Android lagged heavily and Clear-style menus became unreadable with broken blur on some GPUs.
  - In 1.2.30–1.2.32, after removing the grey outer shading on light Liquid glass, the selected `[Grid | List]` toggle and bottom tab bar pill in Liquid mode became invisible on white pages.

## Causes

1. **Extra `RuntimeShader` chained before blur & no Clear menu floor:** `LensLayers.kt` chained `HybridGlassShader.gamma` before Android's Gaussian `RenderEffect` blur (doubling offscreen passes and breaking blur on some Android GPUs) and rendered an extra `aroundNode`; `GlassFace.kt` allowed Clear-style menus to drop all blur and cover; `TiltLight.kt` polled at `SENSOR_DELAY_GAME`.
2. **Opaque white pill on a clear glass capsule:** mobile wraps floating tracks (`LensTrack` in the tab bar and Settings tabs, plus floating `GlassSegmented` in toolbars) in `<Glass>` across all three glass types, but only enabled `overGlass` + translucent pill for `useHybrid()` (Hybrid/Frosted). In Liquid mode, floating tracks still painted an opaque `#ffffff` (`colors.segment`) resting pill. Once 1.2.30 removed the grey shading from light Liquid glass, `#ffffff` on top of clear glass over a `#ffffff` page became 100% invisible.

## Why nothing caught it

- The `page` scene in `apps/mobile/scripts/glass/scenes.mjs` drew an empty tab bar capsule on white/black with no selected pill and no `[Grid | List]` toggle, and no test checked selected-pill contrast on pure `#ffffff` and `#000000` across all glass types.

## Fix

- Applied Hybrid tone directly inside the AGSL shader in `LensLayers.kt`, removed `aroundNode`, set a readability floor (`PANEL_FROST_MIN`, `PANEL_LIGHT_MIN`/`PANEL_DARK_MIN`) for Clear menus in `GlassFace.kt`, and reduced `TiltLight` to `SENSOR_DELAY_UI`.
- Switched all floating glass tracks (`lens-track.tsx`, floating `GlassSegmented` in `group.tsx`, and `SearchButton` in `tab-bar.tsx`) to `overGlass` with a translucent shade (`rgba(0,0,0,0.075)` on light, `rgba(255,255,255,0.16)` on dark Liquid, `rgba(0,0,0,0.34)` on dark Hybrid/Frosted).
- Added `[Grid | List]` and the selected bottom tab pill to the `page` scene in `scenes.mjs` so `npm run glass -w apps/mobile -- page surface=liquid` shows white and black pages directly.

## Prevention

- Every floating track whose outer capsule is `<Glass>` uses `overGlass` with a translucent pill that contrasts against both pure `#ffffff` (light) and pure `#000000` (dark) — never opaque `#ffffff` on light Liquid or black-on-black on dark Liquid.
- Guarded by property tests in `apps/mobile/glass-render.test.mjs` (floating pill contrast on pure white & pure black in every glass type, plus Clear menu readability floor and no chained gamma shader in `LensLayers.kt`).
