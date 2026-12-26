# Hybrid glass froze every page where no graphics card draws it

- **Releases:** none. It was found on the pull request that made Hybrid the default glass (#80). It is here because it would have reached every PC without a graphics card.
- **Effect:** CI failed three times in a row. On a PC that draws on the processor (Remote Desktop, a virtual machine, hardware acceleration off) the Library would have stood still for about 20 seconds.

## What the CI runs said

Since the page tests have a job of their own there were 18 runs: 15 green, then 3 red. The red ones are the three after Hybrid became the default.

| | Green runs | Kit 4.0.5 with Liquid (green) | Hybrid (red) |
| --- | --- | --- | --- |
| Whole job `windows-pages` | 221 to 394 s | 393 s | 558 to 824 s |
| "every page renders", glass | 25 to 28 s | 26 s | 120 to 150 s |
| "tabs, switches, menus", glass (limit 60 s) | 14 to 15 s | 16 s | 55 to 60 s |

So the runs that pass have tests that end in a quarter of their time limit. The new kit was not the cause: the default was.

## Causes

There were four, and each hid the next one.

1. **The shader ran on the processor.** GitHub's machines have no graphics card. Chromium then compiles and runs the shader with SwiftShader, and can't do that beside the page. The kit makes one program with every part for that case, and with a Hybrid face it is the largest there is.
2. **A text was changed without its test.** The note at "Accounts to sync" was corrected with the documents, and `drive.spec` still looked for the old words. That commit was called "docs", so the page tests were not run again.
3. **A test of 17 MB had 5 seconds.** "Continues an interrupted upload" takes under a second alone and over five on a busy machine. Over 300 runs under load showed no hang: every step was slower, none stood still.
4. **A test could wait for ever.** "Checking some accounts again" had a clock that never moved and a wait that ended at once. When a slow test before it left a limit behind, it went round without end. On CI that would have held the job until GitHub stopped it.

## Why it took so long to find

- The first fix was real, but it was for another fault (Direct3D compiled a program nobody had asked for). It was measured with an RTX 4060, which CI doesn't have.
- The failed tests were read one by one. The times of all tests in green and red runs, side by side, showed the cause in one look.

## Fix

- Without a graphics card the kit's plain CSS look is used, as it already was without WebGL2 (`apps/desktop/src/lib/software-gl.ts`). The same pages stand still for 0.3 s at most. PCs with a graphics card keep the full glass.
- `drive.spec` looks for the new words. The upload tests have 30 seconds. The clock of the check test moves when it waits.

## Prevention

- `software-gl.test`: the names of real drivers, on both sides.
- `look.spec`, "glass is plain without a graphics card, and both types are drawn with one": it draws nothing in WebGL here, and it also says that a card is there and draws both types, so a shader that no longer compiles still fails CI.
- When CI fails after a change of a default, compare the time of each test with the last green run before reading a single error. A test that needs more than half of its limit is a finding, also when it passes.
- Never answer a timeout with a longer limit before it is known whether the work is slow or stands still.
- Any change to words on the screen is a code change: search `apps/desktop/e2e` for the old words, and run the page tests.
- A stand-in for a wait has to move the clock.
