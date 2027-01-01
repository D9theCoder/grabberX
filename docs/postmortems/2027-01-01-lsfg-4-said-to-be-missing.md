# The PC said that Lossless Scaling had no LSFG 4, though it has

- **Releases:** 1.2.40 to 1.3.0, on the PC.
- **Effect:** LSFG 4 couldn't be chosen: Settings said that this copy of Lossless Scaling hasn't got it, and a phone that asked the PC for its shaders was refused.
  Lossless Scaling 3.3 has them, shaders 401 to 432.

## Cause

Three of those shaders use only the second of two places for a sampler. For Vulkan the table in `plan4.rs` was changed from the samplers a shader names (1) to
the places it has (2). The PC's `layout_of` (`gpu.rs`) still counted names, so the three didn't match and the whole version was taken for an unknown one.

## Fix

`layout_of` counts places too: one more than the last a shader uses (`places`).

## Prevention

`gpu.rs` has a test with a made-up listing that uses only the second sampler (`cargo test`). `hooks.smooth.test.ts` and `smooth.spec.ts` noticed it with a real `Lossless.dll`. CI has none
and skips them, so run `npm test -- smooth` on a PC that has one after a change in `scripts/lsfg`.
