# RIFE ended the phone app as soon as a video started

- **Releases:** 1.2.40 and 1.2.41. Reported by the user.
- **Effect:** with smooth motion on RIFE, the app closed the moment a video started, on every phone without SVE. The PC's program had the same fault for processors without AVX2 and FMA
  (before about 2013, and some later Pentium and Celeron): there only the helper stopped, and the player said that smooth motion didn't start.

## Cause

`scripts/neural/build.mjs` builds ncnn with `NCNN_RUNTIME_CPU=OFF`, to leave out the copies of its processor code that it picks from while it runs. ncnn then compiles all of itself for the newest
processor the compiler knows: `-march=armv8.6-a+sve+sve2+…` for the phone, AVX2 and FMA for the PC. Nothing asks the processor whether it can. The library loaded, so `hasRife()` said yes, and the
first use of ncnn was an illegal instruction (SIGILL). That is no error to catch: Android ends the app, so the fallback to plain playback never had its turn.

It wasn't left over from the crash of 2026-12-27 ([post-mortem](2026-12-27-mobile-smooth-motion-crashes-and-loop-lag.md)): that was about handles kept across players.

## Why nothing caught it

- RIFE had never run on a phone (ADR-57 said so). `neural-bench` runs the phone's programs on a PC, whose processor has what the PC's build uses.
- The pictures and tests on the emulator leave the library out.

## Fix

`ARM82` and `AVX` are off too, which takes every later extension with them. The library now needs what every 64-bit phone has, and the PC's program what every 64-bit PC has. The graphics card does
the work, so it costs no speed.

Shown with `qemu-aarch64 -cpu cortex-a76` and a software Vulkan driver: `neural-bench` built the old way ends with an illegal instruction where it opens the network, and draws its frames built the
new way.

## Prevention

`scripts/check-apk.mjs` fails when one of smooth motion's libraries uses SVE. It refuses the APK of 1.2.41.
