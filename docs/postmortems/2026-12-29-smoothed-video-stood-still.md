# A smoothed video stood still while its sound went on

- **Releases:** up to 1.2.36, on the phone, with open-svpflow and LSFG. Reported by the user: rare, at 90 fps and more, and gone after a step of one frame.
- **Effect:** the picture stopped at some frame and stayed there. The sound went on. A seek of any length brought the picture back.

## Cause

The number of the next smoothed frame was counted from the start of the video, and its place was `number x step`. The step comes from the
video's measured frame rate, which can change while it plays. The number stayed, so with a larger step the next frame lay far ahead, up to hundreds of source
frames, and nothing was drawn until the video got there. A seek counted anew, which is why it helped. The higher the rate, the larger the
number, and the further the jump.

This was found by reading the code and doing the arithmetic, and it fits all that was reported. It was not seen on a phone.

## Why nothing caught it

The rate of nearly every video stays as first measured. The counting was inside the two GL programs, which no test can run.

## Fix

`FrameClock` holds the number and the step together. A changed step counts again from the last source frame. A change under 2% is ignored, as rates
rounded by the file wander by about that much. Both programs use it.

## Prevention

- `FrameClockTest.kt`: frames keep coming whatever the rate does, and an even pace stays even.
- Count smoothed frames only through `FrameClock`. Logic inside a GL program goes into a plain class, where a test can reach it.
