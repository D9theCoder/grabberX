# Other spellings of the PC's own address passed for public ones

- **Releases:** 1.2.0 to 1.2.15. Found by a rule that writes each address in every way it can be written. No use of it is known.
- **Effect:** a phone with **Can start downloads** may not make the PC fetch addresses of the PC itself or of the home network. The check let through
  long spellings of such addresses (`0:0:0:0:0:0:0:1`) and those that carry an old-style address inside (6to4, Teredo). A link itself is always
  written the short way before the check; the answer of a name server need not be.

## Cause

The check compared text with patterns, and one IPv6 address has many texts.

## Why nothing caught it

Its 36 tests were a list of addresses, each in the spelling everybody uses.

## Fix

`isPublicAddress` lets the URL parser write the one short form first, and refuses 6to4 and Teredo.

## Prevention

- `safety.property`: no address of the PC's own network is public in any spelling.
- Before anything is compared for a security decision, bring it to its one normal form.
