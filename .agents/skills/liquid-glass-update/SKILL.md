---
name: liquid-glass-update
description: Update the desktop app's vendored Liquid Glass kit (apps/desktop/src/components/liquid-glass) to upstream's newest version without losing grabberX's own changes or the Settings → Glass choices. Use when asked to check for, install or review a Liquid Glass UI update, or before running the kit's install command.
---

# Update the Liquid Glass kit

The kit is a copy of upstream's files (https://liquidglass.onemorethink.dev) with a few changes of ours inside. Upstream has no
upgrade guide, only `/changelog.md`. **Never run `npx shadcn … add` over the folder**: it overwrites our changes and
adds components nothing uses. The script here does the update instead.

What is ours:

| Where | What | If it is lost |
| --- | --- | --- |
| `engine.ts`, `controls/glass/runtime.ts` | the frame cap (`createFrameCap` from `apps/desktop/src/lib/frame-cap.ts`) | "Limit glass to about 60 fps" does nothing |
| `engine.ts`, `controls/glass/runtime.ts` | no WebGL glass without a graphics card (`onGraphicsCard` from `apps/desktop/src/lib/software-gl.ts`) | There, and on CI, each page stands still for up to 20 s |
| `glass-button-group.tsx` | `glass={false}` | The video player's buttons draw glass over the video |
| `engine.ts` | a face can magnify | **Magnify** does nothing on Hybrid |
| `engine.ts` | no program with every part (`LAST` is empty), and a dialog's program apart from the page's | On Windows, with an empty shader cache, the first glass comes seconds later and the next page waits half a minute |
| `engine.ts` | `compiled`: whether a program is there | With an empty shader cache the first list stops the window for half a minute |
| `dom-snapshot.ts` | `data-glass-src`, a small picture in place of a big one (ADR-33) | The viewer stops for a moment at each big photo |
| `apps/desktop/src/components/glass-tuning.tsx` (outside the kit) | Applies **Settings → Glass** to every piece | The settings change nothing |
| `apps/desktop/src/components/look-provider.tsx` (outside the kit) | `GlassSurfaceProvider surface={settings.surface}` | **Glass type** does nothing |
| `packages/shared/src/lib/glass-settings.ts` (outside the kit) | `tuneFace`, for the fields of `GlassFace` in `engine.ts` | The settings don't reach Hybrid. Compare the fields after an update |
| `tint={CLEAR_TINT}` on clear glass (outside the kit) | No cover over text of the kit's own, on Liquid | Glass over text blurs, with the blur set to 0 |

The exact text of the first seven is `CUSTOM` in `scripts/kit.mjs`. That list is the source of truth: a new change to a kit
file goes there too, or the next update removes it.

## Steps

Run everything from the repo root.

1. **Check.** `node .agents/skills/liquid-glass-update/scripts/kit.mjs`. It writes nothing. It shows the changelog since our
   version, the files that would change, and what needs a look. If there is nothing new, say so and stop.
2. **Apply.** Start a branch from the one the user names, else from `main`, with no uncommitted changes in the kit's folder. Then
   run the same command with `apply`. It writes nothing while a problem is left:
   - *"has no place to go"*: upstream rewrote the code around one of our changes. Read the new code, find where the change
     belongs now, and correct its `find` text in `CUSTOM`. If upstream now does the same thing itself, remove the change and
     use theirs. Never drop one only to make the script pass.
   - *"now imports …"*: add that one file from upstream (`content` in `/r/liquid-glass.json`), then run it again.
   - *"no such file any more"*: see what replaced it before you delete ours.
3. **Read the diff.** `git diff -- apps/desktop/src/components/liquid-glass`. Look for new defaults and renamed props in the
   components we use (`apps/desktop/src/components/ui/glass.tsx` is the main user). In `engine.ts`, compare what
   `glass-tuning.tsx` relies on: `COHESION`, `PULL`, `getGlassEngine`, the engine's `add`, `remove` and `wake`, and a view's
   `lens`, `dirty` and `parts` (the pieces of the shader it is first drawn with). New optics that make glass heavier at rest have to start from our baseline (`AGENTS.md`, "Every piece of
   glass").
4. **Packages.** If upstream asks for a newer `@ui-sdk/*` than the one installed, update it in `apps/desktop/package.json` and run
   `npm install` from the root. An installed version that is newer already is fine.
5. **The phone has its own port**, which this update does not touch: `apps/mobile/modules/liquid-glass`, with both glass types (ADR-19). The user wants a piece of
   glass to be the same on both apps, so a change to the optics is only finished once it is there too:
   - `HybridGlassShader.kt` and `GlassFace.kt`: the parts of `engine.ts` with a face (Hybrid), its presets and `tuneFace`.
   - `DesktopGlassShader.kt`, `GlassShapes.kt` and `GlassLens.kt`: Liquid, the held lens, shapes, melting, and the values for them.
   - `GlassPressView.kt`, `GlassTrackView.kt`, `overlays.tsx`: press, tabs and menus, with the kit's springs.

   If the script says that the shader, a preset or a spring changed, tell the user what changed and port it in the same branch, unless they want the PC first.
   Look at it with `npm run glass -w apps/mobile` in both types, beside the same piece on the PC (`docs/OFFSCREEN-SHADER-RENDERING.md`).
6. **Version.** Put the new version in the Liquid Glass bullet of `AGENTS.md`. The script reads it from there, so keep the
   wording around it. If the list of our changes changed, correct the table above and that bullet.
7. **Check it** (below), run the script again (it must say "Every file is upstream's plus our changes"), and commit. Follow
   `AGENTS.md` and the user's own rules for commits. Never push to `main` unasked: that publishes a release.

## Checks

```powershell
npm run typecheck
npm run lint
npm test
npm run test:e2e -- look.spec.ts pages.spec.ts shift.spec.ts viewer.spec.ts storage.spec.ts --workers=2
npm run test:e2e -- smooth.spec.ts --workers=1
```

- Stop `npm start` first, and run these when nothing heavy (an Android build) uses the PC. On a busy PC they fail with
  timeouts; run a failed test again alone before you look for a cause.
- Look at the result as well. In the Liquid Glass look, take pictures of Settings with the standard glass and with another
  style and tint (Soft and Pink): the preview, a slider and an open list must all follow. A temporary spec in
  `apps/desktop/e2e/` can do this with `chooseLook` from `helpers.ts` and the `gather-glass` cookie; delete it afterwards.

## Tell the user

The old and new version, what they will notice, that each of our changes is still there, the result of the checks, and
whether the phone's glass was changed with it or is now behind.
