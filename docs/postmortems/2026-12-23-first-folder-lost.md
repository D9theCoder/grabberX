# The first folder of one's own could be given up while it was made

- **Releases:** 1.2.18.
- **Effect:** in a library that was still empty, **add your own photos and videos** could close by itself while the files
  were being copied. The files after the first weren't added, or the folder was gone again, and nothing said why. The larger
  the files, the more likely.

## Cause

The empty Library and the full one were two pages, and each had the New folder dialog in it. The new folder is an account
of the library as soon as it is made, before its files are copied. The page follows the library, so it became the full one,
and the empty one went away with its open dialog. A dialog that goes away stops its copy.

## Why nothing caught it

- `own-files.spec` fell over it now and then, when it was the first to add an account. The second try passed, as other
  tests had filled the library by then, and CI only calls that "flaky".

## Fix

New folder is held by `NewFolderHost`, around both forms of the page. React keeps it, and the copy, while the page changes.

## Prevention

- `page.property` (`src/app/library`) draws the Library with any number of accounts, one after another, and checks that the
  host stays where it is. It fails on the old page.
- A test that needs its second try has found something. Look for the cause before anything else.
- Work that is under way belongs to a component that no change of the data can take away.
