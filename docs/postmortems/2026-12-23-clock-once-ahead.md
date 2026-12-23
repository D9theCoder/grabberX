# A clock that was ahead once held updates back

- **Releases:** automatic updates 0.1.3 to 1.2.15, the wait of a site and the pace of accounts 1.1.20 to 1.2.15. Found by rules with a clock that
  jumps, not by a report.
- **Effect:** after the PC's clock had been ahead for a moment (an empty battery, or another system on the same PC) and was right again:
  - Automatic updates waited for the far date that was saved meanwhile.
  - A site that had asked for a rest was left alone for a day, and then for a day again, each time the app looked.
  - An account checked "in the future" had its turn only when that day came. Posts dated after now gave an account a
    posting rate without end, so it was asked all the time.

## Cause

A time was saved and later compared with now, as if the clock only went forward by itself. The wait of a site had a limit of a day already, but
the limit was worked out again at every look and never saved, so the day never began.

## Why nothing caught it

The tests had one fixed "now". None saved something under one clock and read it under another.

## Fix

- `schedule.ts`: a saved time further off than the next pass can be is planned again.
- `request-budget.ts`: a wait that was cut to a day is saved, so that day passes.
- `update-pace.ts`: a check or a post from later than now counts as unknown.

## Prevention

- `time.property`, `lib.property` and `state.property` ("ends within a day and a window, however often it is looked at") move the clock by days in both
  directions, and restart the app in between.
- A saved time that is later than anything the app could have meant says that the clock was wrong. Decide what happens then wherever a
  time is read back.
