# Six small faults that only rare inputs show

- **Releases:** up to 1.2.15, since the version in the table. Found by rules with random inputs, not by a report.

| What went wrong | Since | Rule that holds now |
| --- | --- | --- |
| The phone decoded a caption twice, so a text that shows `&lt;` became `<` | 1.1.18 | `look.property`: a phone shows the caption exactly as the PC read it |
| **Most viewed** could go in a circle (A before B, B before C, C before A), so the order depended on where it began | 1.1.25 | `time.property`: the order has an answer for any three albums |
| The command shown for copying broke in PowerShell when a folder or option held a curly quote, which PowerShell takes for a straight one | 0.1.0 | `command.property`: the text shown reads back as the same arguments |
| A handle made of dots only, or the name of one of the site's own pages, was taken for an account | 0.1.0 | `links.property` |
| The smallest size a limit shows was refused when it was typed, because it is rounded | 1.2.1 | `look.property` |
| Exactly one minute after too many wrong pairing codes, a phone was told to wait 0 seconds and refused again | 0.1.6 | `phones.property` |

## Cause and lesson

- **Do it twice, get the same.** What cleans or decodes text has to leave clean text alone.
- **An order must hold for three, not only for two.** "Almost equal" is no equality: A may equal B and B equal C while A and C differ. Round first, then
  compare.
- **What is shown must be accepted back.** Try the round trip: show it, read it, compare.
- **The edge belongs to one side.** Where one place says "at least" and another "more than", there is a moment that belongs to neither.

These are the four kinds of rule to try first on any small function.
