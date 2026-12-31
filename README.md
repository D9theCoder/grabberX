# grabberX

A small desktop app that downloads media from social accounts into tidy per-account folders. It is a local
front end for [gallery-dl](https://github.com/mikf/gallery-dl): you fill in a form, grabberX builds the
`gallery-dl` command, runs it, and shows live progress. Everything runs on your own computer; nothing is
uploaded anywhere unless you turn on Google Drive sync.

Windows 10 and 11 (64-bit) only for now.

- Website: <https://d9thecoder.github.io/grabberX/>
- Privacy Policy: <https://d9thecoder.github.io/grabberX/privacy.html>
- Terms of Service: <https://d9thecoder.github.io/grabberX/terms.html>

## Install

1. Download `grabberX-Setup-<version>.exe` from the [latest release](https://github.com/D9theCoder/grabberX/releases/latest).
2. Run it. It installs for your user only and does not ask for administrator rights.
3. The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC".
   Choose **More info**, then **Run anyway**.

On first launch grabberX asks where to keep your downloads (default: `Pictures\grabberX`) and which browser you
are signed in to. grabberX reads that browser's cookies on every run to access accounts you can see; it never
copies or stores them. The phone app signs in by itself and keeps that session on the phone only. If a browser can't be read, switch to another one in **Settings**.

## Using it

- **Download**: pick a site, enter an account (or paste a profile link), choose images, videos or both, and start.
  Instagram and TikTok accounts can bring their stories too.
  Runs queue up, and Stop cancels cleanly.
- **Library**: every account you have downloaded, as a photo and video gallery, with favorites and an **Update**
  button that fetches only what is new. Folders can be renamed or moved to the Recycle Bin from here, and **Find posts** searches captions and dates.
  **Duplicates** finds photos and videos that were saved twice, and **More like this**, in a file's menu, finds what looks like it. The comparing happens on your PC.
- **New**: posts you haven't seen yet, from every account. A post leaves the list once you opened it, made it a favorite, or marked it as seen.
- **History**: past runs with their full logs.
- **Settings**: library folder, cookie browser, defaults, the Classic, Liquid Glass or shadcn look, gallery-dl updates,
  starting with Windows, and experimental Google Drive sync (off by default). Uploads are encrypted on your PC with a
  key only you hold; save its
  recovery key, because without it the files on Drive can't be opened.
- **Phone** (optional): turn on phone access to browse the library from the Android app over your own network or
  Tailscale. With the PC off, the phone downloads by itself and sends the files over later. See [apps/mobile/README.md](apps/mobile/README.md).

Files are saved as `<account>\Image\` and `<account>\Video\`, with a small `archive.sqlite3` per account so
nothing is ever downloaded twice. Your settings and logs stay in the app's data folder. Uninstalling never
deletes either your library or that folder.

## Updates

grabberX checks for a new version, downloads it in the background and installs it when you are not using the
app. gallery-dl is updated separately from **Settings → Look for updates**, because sites change often and
its fixes shouldn't wait for an app release.

## Build from source

You need Node 22 and Windows. The code is one npm workspace: the PC app in `apps/desktop`, the Android app in
`apps/mobile` and the code they share in `packages/shared`. The Windows shell in `electron` installs on its own. Run
these from the repo root.

```powershell
npm ci
npm run dev            # http://127.0.0.1:3210 in a browser; set your gallery-dl.exe path in Settings
npm test               # unit tests
npm run test:e2e       # page tests on a finished build (run `npx playwright install chromium` once)
npm run typecheck
```

To build the installer:

```powershell
npm ci --prefix electron
npm run dist           # release\grabberX-Setup-<version>.exe
```

How it is packaged is written up in [docs/PACKAGING.md](docs/PACKAGING.md), and the design decisions are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Commit message rules are in [docs/COMMITS.md](docs/COMMITS.md). Every push to `main` is built by GitHub Actions, which bumps the patch version and publishes a pre-release, which becomes the latest release that installed apps update to once the Windows and Android builds both pass (a version in `package.json` that has no release tag yet, such as a new minor set by hand, is published as it is).

## Responsible use

grabberX is a convenience wrapper. You are responsible for following the terms of the sites you use it on and
for respecting the people whose content you download. It is not affiliated with any of those sites.

## License

[MIT](LICENSE). grabberX bundles an unmodified copy of gallery-dl, which is licensed under GPL-2.0; its license
text ships in the installer next to it.
