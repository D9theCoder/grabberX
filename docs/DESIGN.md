# Design Handoff: grabberX

> **grabberX**: a local web front end for `gallery-dl`.
>
> **Design system (source of truth for tokens and components):** [`docs/design-system/project/`](design-system/project/) in git, mirrored to https://claude.ai/artifact/QqeuePNc22evgNcg2fzkjD
> It holds `tokens.json`, the brand book `README.md`, and one guideline + live preview per component. This file covers
> screens, behavior and edge cases; when it names a token or component, the design system defines it.
>
> **Sync rule:** always keep the two copies identical. The git copy is the source: commit a change there first, then publish it to the artifact. Never edit the artifact by hand, and never let the artifact overwrite the git copy.
> - Publish order: the content files first, then `project/design-system.json` last, with `lastChange` set to the time and the commit (`c962c35` style).
> - Stage the files from `git show HEAD:<path>` (LF) so the artifact matches the committed blobs, not CRLF working copies.
> - Check after publishing: read back `project/design-system.json` and one changed file, and confirm the sha256 matches the staged copy.

---

## 1. Design principles

1. **One screen does the job.** Pick a source, say what to keep, press Download. Everything else
   is folded away under *Advanced*, with defaults that are already right.
2. **Show the command.** The exact `gallery-dl` command is always visible and copyable, so every
   run can be reproduced in a terminal.
3. **Honest progress.** gallery-dl does not know the total file count up front, so there is no bar by default.
   Counters (saved, skipped, failed), the current file, elapsed time, speed and data downloaded are always shown. Where the site reports a count (X, whole-account runs: the profile's `media_count`), an estimated bar and ETA appear, worded "About 12% · ~N files", and never reach 100% until the run ends.
4. **Monochrome, words for status.** Ink and greys on `paper` (#FCFCFC). Selection is an ink fill
   or an ink radio, never a tinted fill with a colored border. Status is a word with a glyph, never a
   pill or an uppercase label. Color only means *failed* (`danger`) or *wait* (`warn`).
5. **Safe by default.** grabberX decides where files go (§5.4), keeping each account the way it already is
   (new accounts: `<account>/Image`, `<account>/Video`, shared `archive.sqlite3`), so a run never re-downloads
   or scatters files. Sorting and filtering happen in the gallery, on what is already on disk.

## 2. Tokens (summary)

Full list with usage notes: the design system's `tokens.json`. All values are exposed as CSS custom
properties (`--paper`, `--ink`, `--space-4`, …) and mapped into Tailwind v4 with `@theme`.
Components reference tokens only, never raw hex or px.

| Group | Tokens |
|---|---|
| Grounds | `paper` #FCFCFC · `surface` #FFFFFF · `sunken` #F3F3F3 |
| Edges | `line` #E5E5E5 (dividers) · `line-strong` #C9C9C9 (containers) · `control` #8F8F8F (inputs, 3.2:1) |
| Text | `ink` #141414 (18:1) · `ink-2` #5C5C5C (6.5:1) · `ink-3` #8F8F8F (disabled only) · `on-ink` #FCFCFC |
| Meaning | `danger` #B3261E (6.4:1) · `warn` #8A5A00 (5.8:1) · `focus` = ink |
| Type | Schibsted Grotesk (`display` 28/34, `title` 17/24, `body` 15/22, `label` 14/20, `small` 13/18, `stat` 24/28) · Fragment Mono (`code` 13/20, `log` 12/18) |
| Space | 4 · 8 · 12 · 16 · 24 · 32 · 48 px |
| Radius | 4 · 6 · 8 px. Nothing pill-shaped. |
| Elevation | None. Borders only. |
| Motion | 120 ms hover/press, 200 ms disclosure and theme cross-fade, spinner only loops; all off under reduced motion |

**Dark theme.** Every color token has a dark value (design system `tokens.json`, theme `dark`): `paper` #121212 ·
`surface` #181818 · `sunken` #1F1F1F · `line` #2A2A2A · `line-strong` #3D3D3D · `control` #7A7A7A · `ink` #EDEDED ·
`ink-2` #A3A3A3 · `ink-3` #6B6B6B · `on-ink` #121212 · `danger` #F28B82 · `warn` #E0B04A. Components never name a
theme; `globals.css` swaps the variables under `:root[data-theme="dark"]`. An inline script in `<head>` sets
`data-theme` before the first paint from the saved choice (`localStorage` `gather-theme`) or the system setting.

`stage` (#0E0E0E light, #0A0A0A dark) is the ground behind the lightbox, always with `on-stage` (#FCFCFC) for its
text and controls. `on-ink` cannot serve there, because it turns dark in the dark theme.

## 3. Components

The design system ships 16 components with live previews: `Button`, `TextField`, `Segmented`,
`ChoiceList`, `Switch`, `Disclosure`, `CommandBlock`, `Status`, `Stat`, `LogView`, `Notice`, and the
gallery set `Breadcrumb`, `FolderCard`, `Thumbnail`, `Toolbar`, `Lightbox`.

In the Next.js app, build them as React components with the **same props** (`components/index.d.ts`
in the design system is the contract), styled with Tailwind from the tokens:

- Accessibility-heavy behavior comes from native elements first: `details/summary` for
  `Disclosure`, native radios for `ChoiceList`, `<input type="date">` for dates. `Segmented` is a
  `radiogroup` with arrow-key movement (a dozen lines). No date-picker or icon library.
- **No shadcn/ui.** Its default look (soft tints, pills, rings, shadows) is what this system avoids,
  and every component here is small enough to own outright.
- About ten inline SVG icons (24px grid, 1.75px stroke, round caps) live in
  `src/components/icons.tsx` with direct named exports.

---

## 4. Information architecture

```
/            Run          the form + live run panel (90% of use)
/library     Library      every account on disk, as covers or a table; `?view=favorites` for favorites
/library/[account]        one account's media as a gallery
/history     History      past runs, filterable by account and status
/history/[id]             one run: settings used, command, full log
/settings    Settings     gallery-dl path, media root, cookie browser + profile, defaults
```

Top bar: wordmark on the left, then `Run · Library · History`, with `Settings` as a gear on the right.
The current page shows an ink underline 2 px thick. No sidebar except in the Library (§6.0). In a browser, a quiet
`Get the desktop app` text link sits just before the gear and is hidden below 640 px.

---

## 5. Screen spec: Run (`/`)

### 5.1 Layout

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ grabberX          Run  Library  History                   (◌ 2)  ☾   ⚙       │  top bar 56px
├──────────────────────────────────────────────────────────────────────────────┤
│ New run                                                                      │  display
│ ┌─────────────────────────────────────────┐  ┌──────────────────────────────┐│
│ │ SOURCE                                  │  │ COMMAND                  copy ││
│ │ Site   [X ▾] [Instagram] [Bluesky] ...  │  │ gallery-dl -o 'directory=…'  ││
│ │ Account [@ username              ]      │  │   --filter "extension in …"  ││
│ │         ✓ On disk · 1,204 files · 3.1GB │  │   --download-archive …        ││
│ │                                         │  ├──────────────────────────────┤│
│ │ MEDIA   [ Images | Videos | All ]       │  │ [ Preview files ] [Download] ││
│ │                                         │  ├──────────────────────────────┤│
│ │ DATES   (All time)(30 days)(This year)  │  │ ● Running  username  02:14   ││
│ │         (Custom) [from] → [to]          │  │ 312 saved  1,090 skipped  0 ✕ ││
│ │                                         │  │ Video/1834…_1.mp4             ││
│ │                                         │  │ ┌ log ──────────────────────┐ ││
│ │                                         │  │ │ …                         │ ││
│ │                                         │  │ └───────────────────────────┘ ││
│ │                                         │  │ [ Stop ]                     ││
│ │                                         │  └──────────────────────────────┘│
│ │                                         │        (sticky, top: 24px)       │
│ │ ▸ Advanced  (3 changed)                 │                                  │
│ └─────────────────────────────────────────┘                                  │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Container: content `max-width: 1120px`, starting at the left like the Library, side gutter `--space-6` (desktop) /
  `--space-4` (mobile). The top bar spans the window with the same gutter, so nothing moves sideways between pages.
- Grid: `grid-template-columns: minmax(0,1fr) 400px; gap: --space-8`.
- Right column is `position: sticky; top: --space-6`, so the command and the Download button never
  scroll away.
- **Compact.** The page fits a 1280 × 820 window without scrolling while Advanced is folded (an e2e
  test checks it). The title starts `--space-6` below the top bar. Each section is one row: its heading
  (`label`, 600) in an 88 px column, its controls beside it, `--space-4` above and below, a `line` rule
  between rows. Media and Dates carry their hint on the same line. Below 640 px, and between 1024 and
  1279 px (where the 400 px command panel leaves the form too narrow for the column), the heading sits
  above its controls.
- **Every segmented control is one row from 640 px up.** A ragged wrap, with one option alone on a second
  row, is a defect, not a fallback. If a set does not fit, shorten the labels, move qualifiers out of the
  options, or give the section more width; never let it wrap. Below 640 px a long set becomes an even grid
  (`columns`: Site 3, Dates 2), so every row has equal cells. `e2e/pages.spec.ts` checks every
  `Segmented` on Run and Settings at 640, 1024, 1280 and 1440 px.
- The command block scrolls inside itself past 176 px, so a long two-step command never pushes the run
  panel down.
- The page-title row is one fixed height on every page, so Library (with *Update all* beside its
  title) lands on the same baseline as Run, History and Settings.

### 5.2 Sections and fields

| # | Section | Control | Default | Notes |
|---|---|---|---|---|
| 1 | **Site** | `Segmented`: X, Instagram, Bluesky, Pixiv, Reddit, Other URL | X | Sites other than X are in beta until they pass a smoke test (see ARCHITECTURE §9). The `beta` tag sits on the Account field's label while such a site is picked, never inside the options (six tagged options do not fit one row). Each beta option's tooltip says "(beta)". Picking **Other URL** swaps the Account field for a full-URL field. |
| 2 | **Account** | `TextField` with a fixed `prefix` (`@` for X, `bsky.app/profile/` for Bluesky, and so on) | empty | Accepts a handle or a pasted profile URL. On paste, the URL is parsed and only the handle is kept; a link from another site switches the site (or to Other URL). Below it, an **account hint** line (see 5.3). |
| 3 | **Media** | `Segmented`: Images · Videos · All | All | "All" runs images first, then videos, in one job. Each option has a tooltip listing the extensions it covers. |
| 4 | **Dates** | `Segmented` (sm): All time · Last 30 days · This year · Custom. "Custom" shows two native date inputs: *From* → *To* | All time | Both ends are optional. Hint text: "Uses the post date, not the download date." |
| 5 | **Advanced** | `Disclosure`, closed by default, `meta` reads "n changed" when n > 0 | closed | See 5.5. |

### 5.3 Account hint states

| State | Text (`small`) | Color |
|---|---|---|
| Empty | — (nothing shown) | — |
| Typing (debounced 300 ms) | — | — |
| Folder exists | `✓ On disk · 1,204 files · 3.1 GB · last run 3 days ago` | ink-2, with ✓ |
| New | `New account · will create new_account/` | ink-2 |
| Invalid | `X handles are 1–15 letters, numbers or _` | danger |
| Reserved name | `"src" is used by the app itself. Choose a different folder name in Advanced → Folder name.` | danger |
| Run already active | `A run for this account is in progress` (links to it) | warn |

### 5.4 Where files go (decided automatically)

The form has no folder options. grabberX picks the layout when a run starts, on the PC, for both the desktop
and a paired phone:

1. The layout of the account's latest real run (a template set up that way keeps being used).
2. Otherwise what the folder on disk already looks like: by type, by type + year, year / month, or flat.
3. Otherwise by type: `<acct>/Image/…`, `<acct>/Video/…`.

Existing files are never moved. `Run again` and `Update` repeat the run's recorded layout. The command panel
shows the resolved `directory`, so what will be written is still visible. The gallery shows every file of an
account as one stream whatever the layout, so the choice has no effect on browsing.

### 5.5 Advanced (folded)

Grouped into three blocks, each with a `title` heading in sentence case. Each control has a one-line hint.
A changed value shows "Changed · Reset" in `small` `ink-2` after its label; the `Disclosure` meta counts them.

**Quality**

| Control | Default | Maps to | Hint |
|---|---|---|---|
| Image size | **Original** | X: `-o twitter.size=["orig"]` (default already) | "Original is the full file the artist uploaded (X caps at 4096 px)." Options: Original, Large, Medium. Hidden for sites without size variants. |
| Min file size / Max file size | empty | `--filesize-min`, `--filesize-max` | "e.g. 200k, 5M" |
| Include retweets | off | `-o twitter.retweets=false` | X only |
| Include replies | **on** (gallery-dl default, matches AGENTS.md) | `-o twitter.replies=false` only when turned off | X only |

**Pace and limits**

| Control | Default | Maps to | Hint |
|---|---|---|---|
| Wait between pages | 0 s | `--sleep-request` | "Slows page loading. The only setting that helps against rate limits." |
| Wait between files | 0 s | `--sleep` | "Slows downloads, not page loading." |
| Wait after rate limit (429) | gallery-dl default | `--sleep-429` | |
| Retries | 4 | `-R` | |
| Bandwidth cap | none | `--limit-rate` | "e.g. 2M" |
| Stop when caught up | **on** for accounts already on disk, off for new | `-T 20` | "Stops after 20 files in a row are already saved. Makes updates fast." |
| Only the newest N files | empty | `--range 1-N` | Useful for a quick test |
| Parallel downloads | 1 | N workers, each `--range i::N` (or `i:limit+1:N`) and its own `downloader.part-directory` | `Segmented` (sm) 1 · 2 · 3 · 4. Enabled only for sites that do not limit requests (Bluesky, Other URL) and accounts whose resolved layout is by type or flat; otherwise 2–4 are disabled and the hint gives the reason ("X limits requests, so it downloads one file at a time." / "Parallel downloads aren't available for this account's folders."). When active, a line under the command says "Runs as N processes at once…". History shows "Parallel downloads: N at once". |

**Output and session**

| Control | Default | Maps to |
|---|---|---|
| Save metadata (.json beside each file) | off | `--write-metadata` |
| Overwrite existing files | off | `--no-skip` (shows a danger hint) |
| Cookies from | Firefox (from Settings) | `--cookies-from-browser firefox[:profile]` |
| Folder name | account handle | overrides `<acct>`, needed for reserved names |
| Proxy | empty | `--proxy` |

### 5.6 Command panel (right column)

- **`CommandBlock`:** `sunken` body, `line-strong` edge, `radius-lg`, `code` text. One flag per line, each
  ending in a backtick (PowerShell's line continuation). Values in `ink`, flags in `ink-2`. Copy sits
  top-right and reads "Copied" with a check for 1.5 s, announced politely.
- When Media is **All**, the block shows two tabs, `1 · images` and `2 · videos`.
- Long values wrap inside the block, so no flag is ever cut off; each flag still starts its own line and
  keeps its trailing backtick. Copy always copies the unwrapped command.
- **Actions:** `Preview files` (`secondary`: runs `--simulate`, lists what would download without
  writing anything) and `Download` (`primary`, ink fill). Both are full-width in a 2-column row.
- **Disabled reasons** show as a hint under the buttons, never as a silent disabled button:
  "Enter an account first", "gallery-dl not found, check Settings".

### 5.7 Run panel (replaces the empty state under the actions)

| Part | Spec |
|---|---|
| Header | `Status` with account and elapsed `mm:ss` as its detail: "Running · username · 02:14" |
| Counters | Three `Stat`s: **saved** (default), **skipped** (`muted`), **failed** (`danger` when > 0). |
| Current file | One mono line, truncated in the middle (`Video/18342…_1.mp4`), full path in `title`. |
| Speed and ETA | `RunProgress` (src/lib/progress.ts): speed over a 15 s window, bytes from the saved files, all workers and the whole run combined. Bar and "about N min left" only when `total` is known (X, media "All", no date or range limits; one `gallery-dl -j --range 1` probe reads `media_count`). After the run: "avg speed · size downloaded". The task bubble shows `~%` and speed per run. |
| Phase | For "All": `Step 1 of 2 · images`. |
| Rate-limit wait | `Notice` (warning): "Rate limited · retrying in 0:42 (2 of 4)", counting down. |
| Log | `LogView`, collapsed to the last 6 lines and expandable to 320 px max height, scrolling. `#` skipped lines are `ink-2`, warnings `warn`, errors `danger`. Auto-scrolls only while the user is at the bottom. |
| Actions | `Stop` (`danger` button). After the run ends: `Open folder` and `Run again`. |

Empty state (no run yet): one line in `ink-2`, "Runs appear here. Nothing is downloaded until you
press Download."

### 5.8 Component states

Hover, focus, selected, disabled and loading states for every component are defined in the design
system (brand book → States, and each component's guideline). Screen-specific rules:

- Download is never silently disabled: the reason sits under it in `small`. A disabled Download keeps a
  15% ink fill and an ink label (about 13:1), so it still reads as the primary action instead of
  disappearing into the page.
- While a run is active for the chosen account, Download reads `Queue`.
- Focus is always the 2px `focus` outline with a 2px offset.

### 5.9 Responsive

| Breakpoint | Changes |
|---|---|
| ≥ 1024 px | Two columns, as above |
| 640–1023 px | One column. The command panel moves under the form. A **sticky bottom bar** (`paper`, `line` top border) holds `Preview files` + `Download`, plus the run status when one is active. Tapping it scrolls to the run panel. |
| < 640 px | Long `Segmented` sets become even grids (Site in 3 columns, Dates in 2). Date inputs stack. Command preview is folded behind a "Show command" link. 16 px gutter. No horizontal page scroll. |

Touch targets are at least 40 × 40 px everywhere, and the segmented controls reach 44 px tall on phones.
One control height (`--spacing-control`) applies to every control, whatever its size.

### 5.10 Edge cases and copy

| Situation | What the user sees |
|---|---|
| gallery-dl missing / wrong path | `Notice` (danger) under the top bar: "gallery-dl wasn't found at C:\tools\gallery-dl.exe. **Set the path**". Download is disabled. |
| Browser cookies cannot be read | `Notice` (warning) above the run buttons: "grabberX can't read Firefox's cookies. Close Firefox, or pick another browser in Settings." with **Open Settings**. The run still starts. |
| Cookies look signed out | `Notice` (warning): "Firefox cookies for x.com look signed out. Sign in to x.com in Firefox, then try again." The run still starts, since public accounts need no login. |
| Firefox not logged in to the site / cookies expired | Run fails with: "X asked for a login. Open x.com in Firefox, sign in, then run again." |
| Account doesn't exist or is protected | "This account doesn't exist or its posts are protected." |
| Rate limited, retries exhausted | "X is limiting requests. Wait about 15 minutes, or set *Wait between pages* to 2 s." |
| Date *From* is after *To* | Inline error under the dates: "Start date is after end date." |
| Disk full | "The drive is full. 312 files were saved before it stopped." |
| Stop pressed | Status reads "Stopping", then "Stopped". Partial `.part` files are cleaned up and the copy says so: "Stopped. Unfinished files were removed." |
| Second run for the same account | Download label changes to `Queue`. Status reads "Queued · 1 ahead" in `warn` text below the buttons. |
| 0 new files | Done state reads "Up to date · nothing new since last run." |
| Very long handle / custom template | Inputs never grow. Preview line truncates in the middle with an ellipsis. |

### 5.11 Accessibility

- Focus order: Site → Account → Media → Dates → Advanced toggle → (Advanced fields) →
  Copy → Preview files → Download → Stop.
- Every control has a visible `<label>`. `Segmented` is a `radiogroup` with arrow keys.
- `Ctrl+Enter` anywhere in the form = Download (shown as a hint in the button tooltip).
- Run status is announced through one `aria-live="polite"` region, **throttled**: start, every
  phase change, rate-limit waits, and the end. Never per file.
- Each `Stat` is one labelled group: "312 saved".
- Color is never the only signal: failed shows ✕ and the word; a selected segment is an ink fill, not a hue.

---

## 6. Library (`/library`)

A gallery used one account at a time, like a drive tuned for looking at media. How files sit on disk is
grabberX's job (§5.4); sorting and filtering are done here.

### 6.0 Frame

- Library pages use the whole window. Run, History and Settings keep a narrower column that starts at the same left
  gutter.
- From 1024 px a 248 px **sidebar** sits on the left, sticky and full height, with a `line` edge. Below that it
  is hidden and the Library page is the account list.
- The window itself scrolls. The grid has no inner scroller, so virtualization, edge scrolling and sticky bars
  work.

Sidebar, top to bottom:

- **All accounts** (count) and **Favorites** (post count). The current entry is an ink fill with `on-ink` text.
- **Find an account** (mono), filtering the list as you type. `/` focuses it from anywhere on the page, Enter opens the
  first match, Escape clears it. No match: "No account has that name."
- Accounts: 28 px cover (radius 4), mono handle, a 6 px dot when it has new files (title "n new"), file count.
- Footer: "31.1 GB on this PC", a two-part bar (videos `ink`, photos `line-strong`), and both sizes as words.

The sidebar draws at once; counts, covers and sizes stream in.

### 6.1 All accounts

- Header: `Library`, "38 accounts, 21,661 files", with `Check for updates` and `Update all` (every account, queued)
  top right.
- `Check for updates` looks at every account without downloading, one at a time. A panel under the header shows
  progress and `Stop checking`, then the stale accounts with how many files each has to download (counting stops at
  100, shown as `100+`), `Update stale (n)`, and a folded `Not checked` list with a reason per account. Covers and
  table rows carry the same "n to download". An account leaves the list once a download is queued for it. While the
  panel lists stale accounts, the table's own history-based `Update stale` is hidden.
- **Sort accounts**: Last opened (default) · Last updated · Name · Size. **View as**: Covers · Table. Both are
  remembered (`localStorage`, key `grabberx.library`).
- **Covers** (default): columns of at least 232 px. A card is a 4:3 mosaic (one large file left, two stacked
  right, 2 px gaps, `line` edge that turns `ink` on hover, radius 6), the mono handle with "n new" (600) beside
  it, then site, files and size in `small` `ink-2`. Two files split the mosaic and one fills it; cells are `sunken` while
  loading or when there is nothing to show. The whole card is one link.
- **Table**: Account · Images · Videos · Size · Last run · actions, with its search, status and site filters,
  `Update selected`, `Update stale` and `Update all`. There is no Layout column. Row actions: `Update` (starts a
  run with the account's saved settings, "Stop when caught up" on via `-T 20`, and a post-level cutoff at the
  newest stored post ID from `archive.sqlite3` for X, Instagram, Fapello, Pixiv and TikTok, or at the last full run's
  date for Bluesky and Reddit user pages, so both passes stop as soon as they reach already-stored posts; after a failed or stopped update it still bounds the retry by the last
  completed run's checkpoint, and only walks the full account when no complete run exists yet),
  `Pause`/`Resume`, `Open folder`, and an overflow menu with `Move` (inline rename; refuses while a run is
  queued or running for either name, and when the target exists; favorites and history follow the folder) and
  "Use as new run". Rows whose latest unbounded run finished `done` with 0 failures show `✓ Up to date`. Below
  768 px the rows stack.
- Accounts are top-level folders that contain `archive.sqlite3`, so app folders never appear.
- Empty: "No accounts yet. Your first download will show up here." with **Start a download**.

### 6.2 One account (`/library/[account]`)

One flat stream of every file in the account, whatever folders hold them (dot folders and links are skipped).
No folder browsing.
`?file=<path inside the account>` opens the viewer on that file, so a reload keeps the place.

- **Header.** Breadcrumb `Library / account`, the handle as title (mono), `Open folder` and `Update` (primary;
  the same run as the table's Update; reads `Queued` or `Running` while the account has a run), and a meta line:
  site, files, size, "Updated 3 days ago".
- **Toolbar**, sticky at the top of the window (`paper`, `line` below): **Show** All · Photos · Videos ·
  Favorites. **Sort by** Newest · Oldest. **Thumbnail size** Small · Medium · Large (rows of about 128, 196,
  280 px; 120 px when the grid is under 520 px wide). **Select**. The size is remembered; Show and Sort start at
  All and Newest.
- **New since your last visit** is the first section while Show is All and Sort is Newest and files were added
  after the account was last marked seen, with **Mark all seen**. Those posts do not repeat further down. Added
  means created on this PC. The mark starts when the gallery first runs, so an existing library is not all new.
- **Month sections** ("November 2026", `title`), newest first. The date is the post's where the file name
  encodes it (X, Instagram, TikTok links), otherwise the file's modified time. A downloaded file's time is often
  the server's, not the post's, so the name wins. An Instagram carousel and a TikTok photo post stack into one
  tile. The site that decides how names are read comes from run history and is remembered when history is pruned.
- **Tiles** are justified rows, one per post. Files of one post stack: the first is the picture, with a badge top
  right (stack glyph, count). A video has a badge bottom left (play, length) and a 3 px bar along the bottom when
  partly watched. A favorite star bottom right shows on hover and focus and stays when on. In select mode a
  check box top left takes over and the star hides. Only rows near the viewport are rendered.
- **Month rail** (from 1024 px, 112 px, sticky on the right): years, then months with a bar proportional to the
  month's posts. The month in view is bold with an `ink` bar. A click jumps there. Hidden for fewer than two
  months.
- **Select mode.** Select button, `S`, `Ctrl+A`, `Space` on a tile, Ctrl/Shift+click, the context menu, or
  press and hold (§6.5). A tile selects every file of its post; counts name files. The bar sticks to the bottom:
  count and size, Select all, Clear, Favorite, Download, Delete, Done. A mouse drag draws a rectangle that
  selects every tile it touches, whether or not select mode was already on, and scrolls near the edges; starting
  on a selected tile deselects. A finger drag selects the run of tiles from where it began. Esc leaves.
- **Right-click** (the app's `ContextMenu`). One tile: Open, Add to or Remove from favorites, Open with default
  app (desktop) or Open in new tab, Show in folder or Open account folder, Download, Copy image, Copy path,
  Select, Delete. For a stacked post, Download, Copy paths and Delete cover all its files and say how many.
  Several selected: Add n to favorites, Download n files, Copy n paths, Clear selection, Delete n files.
- **Keyboard.** One tile takes Tab. Arrows move (up and down keep the column), Home and End jump, Enter opens.
  Esc in the viewer returns focus to the tile.
- **Download.** One file downloads as itself. Several stream from `/api/media/zip` as one stored zip (at most
  4 GB and 65,535 files). Two files with the same name keep their folders inside the zip.
- **Delete** asks first: "It moves to the Recycle Bin. grabberX still remembers it in the archive, so a later
  update will not download it again." A selection names the count. From source, files are deleted for good and
  the dialog says so. The archive is never touched.
- **Empty.** "No files here yet." with a link to the Library. A filter with no match: "Nothing matches this
  filter. Choose All to see every file." An unknown account: "That account doesn't exist."
- **Thumbnails.** 480 px WebP from `/api/media?...&thumb=480&v=<version>`, built ahead by the warmer, cached by
  size and modified time. Image sizes and video lengths come from the per-folder index, so rows are right on the
  first paint; `/api/media/dims?account=…&all=1` fills the rest.

### 6.3 Favorites (`/library?view=favorites`)

Favorite posts from every account, one section per account (handle linking to it, file count), with the same
tiles, viewer and menus. Removing a star removes the tile; while the viewer is open it waits until the viewer
closes, so `L` can put the star back. A selection may span accounts for Favorite, Delete and Copy paths; several
files download as one zip from one account only ("Choose files from one account to download them together.").
Empty: "No favorites yet. Press the star on a photo or video to keep it here." Favorites, seen marks and resume
points live in `gallery.json` in the state folder, never in media folders or the archive.

### 6.4 Viewer

- `stage` ground. It walks every file in the grid's order, a post's files together. Header: Close, "3 of 128",
  file name, and "2 of 4 in this post" for a stack. Actions: Favorite (`L`, applies to the post), Download,
  Loop and Autoplay (videos), Slideshow, Details (`I`), Show in folder, Copy path, Delete, Fullscreen (`F`).
- Fit to screen; scroll or pinch to zoom, double-click a photo for 100 percent, drag to pan. Arrows move, `R` jumps to a
  random file, `F` fullscreen, Space plays a video, Esc closes.
- **Filmstrip** under the stage: files 56 px high, 2 px apart inside a post and 12 px between posts, the current one
  ringed and centred. A click jumps. It scrubs: swipe on a touch screen or trackpad, or drag with the mouse (it keeps
  its momentum); one mouse-wheel notch is one file. While it moves the stage shows thumbnails.
- **Video player.** No native controls: zoom transforms only the picture, so the control bar (play, ±5 s, seek,
  time, mute, volume, speed, fullscreen) never scales. Fullscreen takes the viewer, never the `<video>`. Speed is
  a snapping slider (0.1×, 0.25×, then every 0.25× to 3×; double-click resets to 1×), held across files of one
  viewer. Double-click or double-tap on the left or right third skips 5 s; a single click or tap plays or pauses.
  Autoplay, volume and mute are remembered (`localStorage` `grabberx.video-player`).
- **Fullscreen video** collapses everything but the picture and its control bar: no header, filmstrip, details
  panel, resume line or status row (the row returns only to report an action). Previous, Next and the keyboard still
  work, and a photo keeps the full viewer. The phone viewer does the same with its header, filmstrip and action bar,
  and swipe up does not open details there.
- **Resume.** The position is saved while playing and on leaving, and cleared in the first 5 s or the last 5
  percent. A resumed video says "Resumed where you left off" with **Start over**.
- **Details:** posted, account, dimensions, size, file, path, link to the post.

### 6.5 Press and hold to select (desktop and phone)

| State | Pointer | Gesture |
|---|---|---|
| Browsing | Touch, pen | Hold **500 ms** while moving no more than **10 px**: select mode starts with that tile selected, and dragging on extends the range. Moving sooner scrolls. The tile shrinks slightly while the hold is pending, so the wait does not read as lag. |
| Browsing | Mouse | The same hold, or press and drag past 6 px, which starts select mode without waiting. |
| Selecting | Touch | **No wait.** A drag that starts mostly sideways selects; mostly up or down scrolls; a tap toggles. |
| Selecting | Mouse, pen | No wait: drag past 6 px. |

500 ms and 10 px are the iOS long-press defaults; Android's default is 400 ms. Apple Photos selects by sliding
in Select mode, with no hold. A timed hold while already selecting (previously 75 ms on the phone) cancelled
quick slides and caught scrolls that began with a pause. A drag that reaches the top or bottom edge scrolls.

### 6.6 Safety

Every path is resolved inside the account folder. `..`, absolute paths, reserved folders, other accounts,
symlinks that leave the folder and non-media extensions are refused.

### 6.7 Motion (desktop and phone)

Apple Photos is the reference: motion follows the finger, carries its velocity, and settles with a small overshoot.
It stays monochrome. Only `transform`, `opacity` and `clip-path` move; `will-change` is set for the length of a
flight only. Tokens: design system `tokens.json`, group `motion`; code: `src/lib/motion.ts`.

| Motion | Behaviour |
|---|---|
| Open | The tile's square crop unfolds into the full-fit frame (transform plus `clip-path`, no squish) while the backdrop fades in (ease-out) and the bars fade and slide 8 px in 120 ms later. It flies from the tile's cached 480 px thumbnail and draws the real file over it as soon as that is decoded, mid-flight, so it lands sharp. Pressing a tile starts that decode. The real tile is hidden for the flight. Videos use their poster. |
| Close | Esc, Close, Back (Android gesture or button) and swipe down all take one exit, and every bar (the video bar included) fades out with it: the picture flies to wherever its tile is now, scrolling the tile into view first (its position comes from the layout, so a virtualized tile works). With no tile (reload on `?file=`, a favorite that left the list) it fades with a slight scale. |
| Drag to dismiss (phone) | The photo follows the finger and shrinks toward 0.8 while the backdrop fades; the bars and the neighbouring files are hidden for the drag. Past 110 px, or 60 px with a fast flick, the close flight starts from that pose; otherwise it springs back. |
| Swipe between files (phone) | The settle starts at the release speed (180 to 380 ms), measured from the touch events' own times so a busy frame does not drop it. A touch during the settle catches it where it is and commits the file it was heading to. Both ends resist progressively (rubber band). The next file crossfades from its thumbnail to the full image only once the full image is decoded off the main thread; the thumbnail stays under it until the fade ends. A video keeps one source, so landing on it never reloads it. The filmstrip glides. |
| Zoom | Pinch and drag may pull past 1x, the maximum and the edges, and are eased back on release. A released pan glides. A mouse wheel eases toward its target (120 ms time constant) around the cursor; a trackpad pinch is not smoothed. Double tap or double click is a 250 to 400 ms spring. |
| Open and leave an album | The pictures on a Library card fly from the card into their own tiles in the album (zoom spring, transform and `clip-path`), while the rest of the page fades in. Coming back, the tiles on screen fly into the card's cells; a cover with no matching tile only eases from 1.06. Nothing grows to the window. Without a tapped card (reload, deep link) the page only fades. Card order changes (sort) FLIP. |
| Grid reflow | Column or size change, filter, sort, delete, and unfavoriting in Favorites move the tiles from where they were (one FLIP mechanism for both grids). Only drawn tiles move; tiles entering the window fade in. A window resize does not animate. A size or column change keeps the tile in the middle of the window where it was. |
| Pinch the phone grid | The grid scales live around the fingers; the column count steps at 1.3x or on release past 1.12x, with a haptic tick where supported. Ctrl+wheel, and a trackpad pinch, step the desktop size Small, Medium, Large. |
| Desktop prev/next | No slide. The picture on screen is held until the next one is decoded (at most 700 ms), then dissolves over 120 ms; a neighbour already decoded, or a held key, swaps at once. Two files on each side are decoded ahead. A two-finger sideways swipe steps once. A slideshow dissolves over 500 ms. |
| Menus and dialogs | Every desktop menu (right-click and app menu, a library row's ⋯, the task bubble) grows out of the corner it hangs from: scale 0.9 to 1 and a fade on the menu spring (`--ease-spring-menu`, 312 ms, a hint of overshoot). Delete dialogs scale in from 0.94 over a fading scrim. Closing is quicker than opening: 140 ms, a fade and a shrink to 0.96 (`usePresence`), so nothing vanishes in one frame. On the phone every menu, confirmation, prompt and the Offline sheet is a bottom sheet on the sheet spring, and slides back down to close. Inline confirmations (History) fade in. |
| Chrome | The phone menu and details are bottom sheets (slide up, scrim fade, drag down to dismiss); the photo shifts up for details and the stage never resizes. The selection bar slides in as the tab bar slides out. Check marks pop, a selected tile shrinks to 0.9 and keeps its ring, the favorite star and badge pop when switched on, the zoom pill and skip cue fade. Desktop details and the delete box fade in. |

**Reduced motion.** `prefers-reduced-motion` removes every flight, slide and spring. CSS motion is cut by the global
rule in `globals.css`; scripted motion goes through `animate()` in `src/lib/motion.ts`, which keeps only an opacity
change (at most 120 ms) and otherwise finishes at once. Opening and closing then crossfade in place.

## 7. History (`/history`, `/history/[id]`)

- List: `Status`, account, media, started, duration, saved/skipped/failed.
- Below 768 px each run becomes a stacked line with the same fields, since the eight columns cannot fit.
- Detail: the settings used (read-only summary), the exact commands, full log (with
  `content-visibility: auto` for long logs), and `Run again`.

## 8. Settings (`/settings`)

Plain form, saved on blur with a quiet "Saved" tick, in this order:
gallery-dl path (with a `Check` button that runs `--version`, `Look for updates` and the installed
version beside it) · Media root (default: the app folder) · Session (Cookie browser, profile, and a
`Check cookies` button) · Defaults for new runs · Runs · Automatic updates · Appearance (Theme: System,
Light, Dark) · Desktop app (desktop only) · About (last). "Defaults for new runs" has no folder layout (§5.4).

**Desktop app → "Keep grabberX in the tray when the window closes"** (`closeToTray`, on by default). On: closing
hides the window, a one-time balloon says grabberX is still in the tray, and scheduled runs and app updates keep
working; Quit lives in the tray menu. Off: closing quits, after the usual "downloads are still running"
question when a run is active.

**Top bar.** A `ThemeToggle` sits just left of the Settings gear: the moon in light, the sun in dark, labelled
"Switch to dark mode" / "Switch to light mode". The switch cross-fades the page in 200 ms.

**Task bubble.** While any run is running or queued, a pill left of the theme switch shows how many (a spinner
while one runs, a clock while all wait), labelled "Tasks: 1 running, 2 queued". It disappears when the queue is
empty. Clicking it opens a panel listing running runs first, then the queue in start order: the folder, its
status and detail ("Videos 2/2 · 1,284 saved" or "#1 in line"), and Stop (running) or Cancel (queued). A row
opens that run in History; the footer opens History. Esc or a click outside closes it. The bubble polls
`/api/runs` every 2 s while something runs and every 5 s otherwise, not at all in a hidden tab, and refreshes at
once when this page starts a run.

**About → Check for updates** (desktop only). Shows the updater's state under the button: "Checking for
updates…", "grabberX is up to date. Checked 2 minutes ago.", "Downloading grabberX 0.2.0 · 42%", or "Couldn't
check for updates: …". Once an update is downloaded the button becomes "Restart and update" (asks first while
downloads run). The tray menu has the same item. Settings is deliberately
narrow (max 672 px): it is read one field at a time, while Run and History use up to 1120 px
and the Library uses the whole window. All of them start at the same left gutter.

`Check cookies` probes x.com with the selected browser, since Settings has no account to check. It
shows the same two warnings as the Run screen, and reads nothing when the browser is **None**.

**Mobile gallery.** Lists paired phones with inline rename, `Remove`, and a per-device **Can start downloads**
switch (off by default). Turning it on lets that phone queue downloads onto the PC from `/m/download` and `/m/share`.
A second switch, **Can change favorites** (off by default), lets that phone add and remove favorites (§8.1). Three more,
also off by default, follow ADR-16: **Can manage runs and history** (stop any run, clear the queue, delete runs, clear
History), **Can delete and rename** (send files to the Recycle Bin, rename an account folder) and **Can change
settings** (the phone's Settings page and pausing an account).
When a Tailscale address is present, pairing defaults to it and explains that using one address keeps a single browser origin
and offline cache at home and away.

**Offline on phone.** Controls whether paired phones keep an offline copy of the library (`Allow offline sync on paired phones`,
off by default). The PC prepares the copies by itself, newest first, and a phone collects them whenever it is
online, so nothing here needs to be pressed again. While it is on, a status box says in one sentence what the PC is doing
(`412 of 840 files ready (1.1 GB).`, then `Preparing the rest, about 20 min to go.`, or why it is paused: a running
download, or battery), names the file being worked on (`Converting 1800…_1.mp4 · 42%`) and shows the video converter
(`Video converter: <name>`). The converter ships with grabberX, so the only warning, **Videos can't be prepared**, means a
damaged install and tells the user to reinstall. Grouped into:
- **Quality:** `Offline copy quality`, `Very high` (default; photos up to 3072 px, videos up to 1080p), `Balanced` (2560 px,
  1080p) or `Compact` (1920 px, 720p), with one line saying what it means. Pictures and videos that are already small are
  kept exactly as they are.
- **What to save:** `All accounts` or `Selected` account checkboxes, `Files per account` (`All`, `50 newest`, `200 newest`,
  `500 newest`, or a custom count), `Include images` and `Include videos`.
- **Limits and behaviour:** `Phone storage limit (MB)` (the phone keeps the newest files that fit), `PC cache limit (MB)`
  (shows what the prepared copies take now) and `Only prepare while plugged in`.

The hint notes that anything saved on the phone is visible to anyone who can unlock it.

### 8.1 Mobile screens (`/m`, `/m/download`, `/m/history`, `/m/settings`, `/m/share`, `/m/offline`)

Apple Photos is the reference for layout and gestures, without its translucent "glass": bars are opaque `paper`
with a `line` edge, and colour stays monochrome. Targets are at least 44 px.

- **Tabs.** A fixed bar at the bottom: **Library**, **Favorites** (`/m?view=favorites`), **Download** and **History**.
  The viewer covers it; select mode replaces it.
- **Folder names.** An account folder named like a phone page (`download`, `history`, `settings`, `offline`, `pair`,
  `share`) or a file the gateway serves (`api`, `sw.js`, `ca.crt`) opens at `/m?account=<name>` instead of `/m/<name>` (`albumHref`), so no account is hidden.
- **Back.** The Android Back gesture closes the top layer first (menu, sheet, viewer details, viewer, select mode,
  and in the offline view the open account) and only then leaves the page.
- **Library (`/m`).** Two columns of account cards (a cover mosaic of up to three of the newest posts, the mono folder name,
  file count and "n new"). Header buttons: **Settings**, **Offline on this phone** and **Library options** (Sort
  accounts by Last opened, Name or Size, remembered on the phone; **Check all accounts for new files**; Settings).
- **Account (`/m/<account>`).** One flat stream, as on the desktop; links to a folder inside it land on the account.
  Square tiles in month sections with sticky headers, 2, 3 or 5 across (menu, or pinch; remembered). Badges: file
  count for a stacked post, length for a video, a star for a favorite. **Select** and a **⋯** menu (Show All, Photos,
  Videos, Favorites; Sort by Newest, Oldest; tiles across; and for the account **Check for new files**, **Pause** or
  **Resume automatic updates** and **Rename folder**) sit in the header. Rename asks for the new name in a bottom-sheet
  prompt and moves the phone to the new address. There is no "New since your last visit" section, and the phone never
  marks anything as seen.
- **Select mode.** **Cancel** and **Select all** in the header; the bottom bar has **Download**, "n selected",
  **Favorite** and **Delete**. Delete asks first ("Delete 3 files?", "They go to the Recycle Bin on the PC, so you can restore them there.") and
  removes the tiles once the PC answers; files the PC could not move stay and are counted in a notice. Press and hold works as in §6.5. Several files come back as one zip (at most 5,000 files, 4 GB).
- **Viewer.** Swipe sideways for the previous or next file, up for details, down to close (with details open, down
  puts them away first). A tap hides the bars on a photo and plays or pauses a video. Pinch or double-tap zooms a
  photo; double-tap on the left or right third of a video skips 5 s. Header: Close, date and time, "2 of 4" inside a
  stack, and for a video a **⋯** menu with Loop and Autoplay. A filmstrip that can be swiped to scrub sits above the bar **Download**,
  **Favorite**, **Details**, and **Delete** when the phone may delete. Details show the date, account, post position, dimensions, size, file name and
  **Open the post**.
- **Favorites.** One section per account (name, post count), the same list as on the PC. Empty: "No favorites yet.
  Press the star on a photo or video to keep it here."
- **Who may change favorites.** Settings → Mobile gallery has **Can change favorites** per phone, off by default.
  While it is off the star and the select bar's Favorite are disabled and the list is read-only.
- **Offline on this phone** (a bottom sheet over the Library). One plain sentence about the sync (`Saving offline copies,
  412 of 840.`, `All 840 offline copies are saved (1.1 GB).`, `Waiting for the PC to prepare 30 more copies.`, `Can't reach
  your PC.`, `Waiting for a connection.`, `This phone is out of storage.`, `Sync is paused.`) with a second line for the
  reason or the time left, a progress bar, thumbnail and copy counts (`Offline copies: 412 of 840, 1.1 GB, 30 not made yet,
  2 can't be converted`), storage used, **Check now**, **Pause sync** (**Resume sync** while paused), **Open offline
  view**, **Clear offline data** and **Forget this phone**. There is no sync button: the phone syncs by itself.
- **What a sync does.** It runs from the moment any phone page opens and keeps running. It saves the index and the
  thumbnails, then the copies the PC has finished, newest first, and looks again soon after, so copies finished later are
  collected without anyone asking. Losing the connection or the PC makes it wait and say so, and it carries on by itself;
  it never stops at the first batch. A file the PC cannot convert is counted and not asked for again. A removed phone
  wipes its offline data. **Clear offline data** leaves sync paused until **Resume sync**.
- **Background download.** On Android Chrome the remaining ready copies are handed to Background Fetch when the app leaves
  the screen: "Android is saving copies in the background. You can close grabberX." The service worker keeps going while
  copies are ready; the page takes over if Android's downloads stall. Elsewhere the page downloads them itself.
- **Offline view (`/m/offline`).** The same Library, Account, viewer and Favorites screens, read from the phone,
  without the Download tab. A banner says "Offline, last synced <time>" with **Try again** (or "Offline copy" with
  **Live library**). The viewer shows the saved copy ("Saved offline copy"), else the thumbnail with a note.
  Download and Favorite are disabled. With nothing synced: "Can’t reach your PC" and **Try again**.
- **Download (`/m/download`).** The desktop Run form itself (`RunForm`), stacked one column: every site (X, Instagram,
  Bluesky, Pixiv, Reddit, Other URL), Media, Dates, and Advanced, with the same account hint (read from
  `GET /m/api/downloads/hint`; the hint does not link to the run). The header's ⋯ menu has **Clear the form**. Pasting an X
  post link adds an **Only this post** switch (on by default). `Preview files` and `Download` (`Queue` while the account
  has a run) sit side by side in a bar fixed above the tabs, with the reason under them when they are disabled. Below the
  form, **Running now** (or **Recent runs**) lists the active runs and the latest finished ones with status, counters and
  progress; each row opens the run, and **See all** opens History. There is no command panel: the phone never sees PC
  paths. When **Can start downloads** is off for this phone, a notice explains how to turn it on in PC Settings.
  `?site=&account=` prefill the form (used by the share page's **More options**).
- **History (`/m/history`, `/m/history/<id>`).** The PC's runs, newest first, as rows with the account, status and
  counts; a ⋯ menu holds Retry failed, Stop all, Clear queue and Clear History. A run's page shows its outcome, counters,
  progress, **Stop**/**Cancel** or **Run again**, **Open album**, the settings it used (secrets masked) and the last 400
  log lines. Delete from History is in its ⋯ menu.
- **Settings (`/m/settings`).** The PC settings a phone may change, saved as they change, as on the desktop: Downloads
  (default media, cookies browser and profile), Runs (runs at the same time, history retention), Automatic updates and
  Offline on phones. Each section says "Saved" or shows the PC's error. A last section lists this phone's switches. The
  gallery-dl path, the media folder, the folder layout, closing to the tray, pairing and the switches stay on the PC.
- **Disabled actions.** An action whose switch is off is shown disabled with one line naming the switch to turn on in
  Settings → Mobile gallery on the PC; it is never hidden.
- **Share target (`/m/share`).** Installed PWA share target (`share_target` in `manifest.ts`, GET `title`/`text`/`url`).
  Takes the best link in `url`, `text` or `title` (an X post first, then any supported site, then any web link). An X post
  offers **Download this post** and **Download all media from @handle**; another site's link with a readable profile offers
  **Download all media from @name** (or `name on Bluesky`) and **Download just this link**; any other link offers
  **Download this link** (runs as Other URL). `Images` / `Videos` / `Both` applies to the account and link buttons. The
  live `Runs` list sits below.

---

## 9. Copy voice

Short, plain, second person, no exclamation marks. Verbs on buttons: **Download**, **Preview files**,
**Stop**, **Update**, **Run again**, **Open folder**. Don't say "scrape", "job", or "extractor"
in the UI. Say **run**, **account**, **files**.

---

## 10. Proposed redesign (not built)

Everything above describes the app as it is. This section describes a proposal that has not been approved or built.
When a screen here ships, move its rules into the matching section above and delete them from here.

Clickable mockup (private to its owner): https://claude.ai/artifact/BixBMDKpsSjVoZcLUdMtCL

A quiet desktop look modelled on Apple's Mac apps, without glass: every surface is solid, with no translucency or
backdrop blur. It replaces §1 to §3 and the design system's look. `docs/DESIGN-RULES.md` still applies. The mockup
uses made-up data and drawn stand-ins for photos.

**Look**

| Part | Proposal | Replaces |
|---|---|---|
| Color | White and `#f5f5f7`, text `#1d1d1f`, secondary `#6e6e73`. One accent, blue `#0071e3`, for actions and selection; red `#d70015` only for failures and removal | Monochrome tokens |
| Dark theme | `#1c1c1e` and `#262628`, accent `#0a84ff`, red `#ff453a` | Current dark tokens |
| Type | The system font on Apple devices, Inter on Windows. 13 px body, 28 px page titles, tighter tracking as size grows. Monospace only for commands and logs | Schibsted Grotesk |
| Shape | 7-8 px controls, 12 px groups and tiles, square pictures inside an account | 4 / 6 / 8 px radius |
| Navigation | A solid 212 px sidebar: Download, Library, History, with Settings at the bottom | 56 px top bar |
| Controls | Grouped rows with hairline separators, segmented controls, switches, pop-up menus, small centered alerts | Form cards |

**Screens**

| Screen | Idea |
|---|---|
| Download (today's Run) | One centered column: a large account field with the site menu and suggestions from the library, then rows for Media, Posted, Options and Terminal command. Recent accounts sit below as covers |
| Download | While running: the account's cover, a thin progress bar, the file count and Stop, with saved pictures filling a grid underneath |
| Library | Accounts as square albums, Favorites first, or a list. Check for updates adds a count badge to accounts with new posts and one button that updates only those |
| Library | Right-click or the "..." button on an album: Open, Update, Show in Folder, Pause Updates, Rename |
| Account | Month sections and an All / Photos / Videos switch |
| History | A list grouped by day beside the chosen run: what went wrong and what to do, the counts, the log and the actions |
| Settings | Tabs: General, Downloads, Phones, Offline. A red dot marks a tab that needs attention. Each paired phone opens its own page of permission switches |
| First run | The library folder, the sign-in browser and Continue |

**Behavior and motion**

- Buttons respond on press (scale 0.97); menus grow from their control in 180 ms; the segmented thumb and switches
  slide on `cubic-bezier(.32, .72, 0, 1)` in about 250 ms; alerts settle in 240 ms. Nothing moves on its own. All motion
  is off under reduced motion.
- Only removal asks for confirmation.
- The mockup does not draw every setting and action of today. Anything missing is meant to stay.

**Open before building**

- The viewer, selection mode and the phone screens are not designed.
- Apple's own font cannot ship with a Windows app, so Inter would be bundled.
- Components: menus, switches, segmented controls and alerts would come from shadcn/ui on Base UI, restyled to these
  values, replacing the "No shadcn/ui" rule in §3. ObsidianUI's animated components do not fit this direction.
  Nothing is installed.
