# "Check for updates" failed in an app built on a PC

- **Releases:** every installer made with `npm run dist` on a PC. Reported by the user, with one of 1.2.37.
- **Effect:** each check answered `ENOENT: no such file or directory, open '…\resources\app-update.yml'`, and the app never updated itself.

## Cause

electron-builder writes `app-update.yml` only when it is given a publish target, and only CI gave one. The docs called that "off for local builds", but the button and the timer were still there.

## Fix

Without that file the shell writes one to its own folder and reads that (`updateConfigFile` in `electron/lib.cjs`). `setFeedURL` wouldn't do: the download reads the file too. What can go wrong with a check is
said in plain words (`updateProblem`), and what Windows or Chromium said is in the log.

## Prevention

`app-updates.property.test.ts`: the releases are found in every build, with or without the file, and no message holds a path or a code.
