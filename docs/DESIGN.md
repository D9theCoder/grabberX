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

1. **One screen does the job.** Name an account, say what to keep, press Download. Everything else
   is folded under *Options*, with defaults that are already right.
2. **The command is one click away.** The exact `gallery-dl` command sits under *Terminal command*,
   copyable, so every run can be reproduced in a terminal.
3. **Honest progress.** gallery-dl does not know the total file count up front, so there is no bar by default.
   Counters (saved, skipped, failed), the current file, elapsed time, speed and data downloaded are always shown. Where the site reports a count (X, whole-account runs: the profile's `media_count`), an estimated bar and ETA appear, worded "About 12% · ~N files", and never reach 100% until the run ends.
4. **Quiet, with one accent.** Modelled on Apple's Mac and iOS apps. Classic, the default look, is without glass: solid
   surfaces, no translucency or backdrop blur. Liquid Glass and shadcn have materials and colours of their own (§2.1). In
   every look one color marks actions and what is selected, and red marks failures and removal. Status is a word, never a color alone.
5. **Safe by default.** grabberX decides where files go (§5.4), keeping each account the way it already is
   (new accounts: `<account>/Image`, `<account>/Video`, shared `archive.sqlite3`), so a run never re-downloads
   or scatters files. Sorting and filtering happen in the gallery, on what is already on disk.

## 2. Tokens (summary)

These are Classic's values. Liquid Glass keeps the colours and changes sizes and shapes (`glass.css`); shadcn has its own set
(`shadcn.css`). Full list with usage notes: the design system's `tokens.json`. The values live in `apps/desktop/src/app/globals.css` as
Tailwind v4 `@theme` variables (`--color-*`, `--radius-*`, `--text-*`). Components reference tokens, not raw hex.

| Group | Light | Dark |
|---|---|---|
| Grounds | `paper` #F7F7F9 (white glass and white fields need a page to stand out from) · `sunken` and `side` #EEEEF2 · `surface` #FFFFFF | `paper` #1C1C1E · `sunken` #262628 · `side` #242426 · `surface` #323234 |
| Edges | `line` 9% black · `line-strong` 15% black · `control` #8E8E93 | 10% and 18% white · #7C7C80 |
| Text | `ink` #1D1D1F · `ink-2` #6A6A6F · `ink-3` #AEAEB2 (disabled only) | #F5F5F7 · #A1A1A6 · #6E6E73 |
| Accent | `link` #006AD4 · `primary` #0071E3 · `on-primary` white (`accent` is shadcn's own name, a grey) | `link` #4DA3FF · `primary` #0A6FE0, on which white words have 4.8 to 1 |
| Meaning | `danger` #D70015 · `warn` #9A5B00 | #FF453A · #FF9F0A |
| Fills | `fill` and `fill-2`, a grey at 10% and 17%, for quiet buttons, tracks and hover | 24% and 36% |

| Group | Desktop | Phone |
|---|---|---|
| Type | The system font on Apple devices, Inter elsewhere. `display` 28/34, `title` 17/22, `body` and `label` 13/18, `small` 12/16. Monospace (system) only for commands, logs and paths | `display` 32/38, `title` 18/24, `body` 16/22, `label` 15/20, `small` 13/18 |
| Radius | 6 · 8 · 12 px | 8 · 10 · 14 px |
| Control height | 30 px (28 small) | 40 px (34 small), and at least 48 px to hit |

In Classic, elevation is two shadows only: `shadow-lift` (a segmented thumb, a switch knob) and `shadow-float` (menus,
dialogs, sheets). Motion has one table for both apps, `DURATION` in `packages/shared/src/lib/motion-core.ts` (§6.7): a press
scales to 0.97 in 120 ms, menus take 150, dialogs 220 and every exit 110. No file writes a number of its own
(`motion-table.test.ts`). Under reduced motion only opacity and colour change, in 120 ms.

`stage` (#0E0E0E light, #0A0A0A dark) is the ground behind the lightbox, always with `on-stage` (#FCFCFC) for its
text and controls.

The theme starts from the system setting. An inline script in `<head>` sets `data-theme` before the first paint
from the saved choice (`localStorage` `gather-theme`); `globals.css` swaps the variables under
`:root[data-theme="dark"]`. Components never name a theme.

### 2.1 The desktop's three looks

**Classic is grabberX. The others are options**, and the same holds on the phone (§8.2). A new screen is drawn and finished in Classic first. Shared
controls have to work in every look, but **Liquid** (the type of glass) and **shadcn** get repairs only, no ideas of their own. The **cover colour**, an album's newest picture blurred behind the top of its page (`data-extension` in
`glass.css`), is there for glass to bend, so only Liquid Glass has it.

Settings → General → **Look**: **Classic** (the default; the rest of §2 is about it), **Liquid Glass**
or **shadcn**. The choice applies at once and is
remembered (`localStorage` `gather-look`, copied to a cookie so the server sends the right controls); a second inline
script in `<head>` sets `data-look` (`glass` or `shadcn`, none for Classic) on `<html>` before the first paint.

**Liquid Glass** is drawn with [Liquid Glass UI](https://liquidglass.onemorethink.dev), a kit of React components that use
WebGL2 (ADR-20). It works without Windows' Transparency effects, but follows that setting (see Accessibility).

- **Material.** Glass is only for what floats over content (toolbars, tab bars, menus, the selection bar) and for controls over
  photos and video. An account page's Back and actions lie over its cover, so they are glass too, and so are a page's own buttons above its title (`PageBar`: New, an album,
  Duplicates, Search, More like this, Storage, Processed videos), which float at the top as the page scrolls. Everything on a flat page or in a dialog is painted, in Hybrid and in Liquid: buttons, links drawn as
  buttons and pickers are grey capsules without an edge (`button`, a step darker than the track of a segmented control), fields are white ones (`surface`) with a hairline edge, and the main button is filled with the accent. With more contrast asked for, buttons get an edge too. Switches,
  sliders and segmented controls are flat at rest and turn to glass only while held or dragged. The sidebar, groups, rows, tiles, the filmstrip
  and dialogs are plain surfaces. In a bar, a control is the kit's glass as it comes.
- **Painted controls move like glass** (`data-flat`): the kit draws them in their own colour, without an edge, a shine or a shadow, and nothing from the Glass
  settings. They swell under the pointer and under a press, and a press lights them a little (`FLAT_PRESS`): the kit's full light turned light grey white and hid the
  words of a dark button. They are not pulled along by a drag and don't melt together.
- **Bars of tabs** (Settings, an album's filters, Grid and List) are glass in every type. The kit's own tabs have a flat track in Liquid, so there
  `BarGlass` lies under them.
- **What opens or arrives by itself** (the Updates panel, an ⓘ, Undo, the hint for a dragged link) is a `FloatingPanel`: frosted glass in every type, as it holds
  words. It follows the Glass settings, Liquid's Blur and tint among them. The right-click menu stays solid: long, and opened over photos, it was hard to read as glass.
- **Dark Liquid glass** is the grey of the phone (`LIQUID_DARK`), not the kit's black, and so is the list that opens out of a button.
- **Light Liquid glass** has a thin, faint line for its edge in place of the kit's shading, in both apps: on a white page that shading was a grey ring
  (`LIGHT_SHADE` in `packages/shared/src/lib/glass-settings.ts`). Dark glass, Hybrid, Frosted and the held lenses keep it.
- **Sidebar.** A panel floating 8 px inside the window. On an account page the newest picture, blurred, carries on
  under it.
- **Toolbars.** No bar and no ground under one: nothing fades or hazes what scrolls under them, or their glass would show a blank page. Controls float, the mouse goes
  through between them, and they start at the same height on every page. Actions that belong together share one body of glass, and one that removes something has a piece of its own. Actions with a clear icon show only the icon, with their name as a tooltip; **Select**, **Update** and the
  other main actions keep their words. Until its glass is drawn, a bar has a frosted ground of its own, so what scrolls under it never shows through its words. Back is a round button.
- **Menus and questions.** In a bar a picker is the kit's select: its list swells out of the button, holds on by a neck and lets go. On a page
  the picker does the same in its own flat grey. In a dialog, and until the glass of the list is compiled (half a minute with an empty shader cache, once per
  graphics driver), the list is a plain panel like the right-click menu: it springs out of the button (scale and a few px of travel) while its
  choices rise into place one after another. Paint never turns into glass and back: that ended in a jump on the last frame. For the same reason
  what moves with words in it ends on whole pixels of the screen and keeps one layer throughout (`data-whole-pixels`, `motion-menu-in`). A confirmation is the kit's alert, with Cancel first and the answer that removes something in red. Every dialog keeps the kit's shape,
  buttons and motion, on the plain surface of the right-click menu: white, or `surface` in the dark. Nothing of the page shows through it.
- **Shapes.** Capsule buttons, fields and segmented controls; 54 px rows; 22 px group corners; section names in title
  case.
- **Viewer and selection.** Dark in both themes. As in the other looks, a window with room gives the toolbar a row above the picture
  and the filmstrip one below it (§6.4); the toolbar's buttons are glass on the dark ground,
  the filmstrip and details sit on plain dark panels, and the video controls are see-through capsules under the video,
  or over it where there is no room and in full screen. The selection's actions are a floating bar over the grid.
- **Accessibility.** Increased contrast strengthens lines and text and drops the cover colour. Under reduced motion the
  glass stands still. With **Follow Windows' transparency** on (off unless chosen: many turn Windows' Transparency effects off for the sake of Windows alone), glass is nearly solid and more blurred while those effects are off, and the cover colour goes (`calmGlass`). Without WebGL2, or where no graphics card draws the page (Remote
  Desktop, a virtual machine), the controls keep a plain CSS look.
- **Glass settings.** While the look is Liquid Glass, Settings → General has a **Glass** group: a preview over colour,
  **Glass type** (Hybrid, the default, which blurs what is behind it; Liquid, which shows it sharp and bends it more; Frosted, milkier and quieter),
  **Style** (Standard, Clear, Soft), **Tint**, sliders for transparency, edge bending, color fringe, magnify,
  color strength, shine and shadow, switches for the light that follows the mouse,
  the stretch on drag, buttons melting together, **Follow Windows' transparency** and **Limit glass to about 60 fps** (off, the default: glass moves at the screen's own rate), **Motion speed** (Standard, or Quick, which plays menus, lists and changing labels in less time), and **Reset**, which keeps the type. Hybrid and Frosted also have **Frost** and **Edge width**,
  Liquid **Blur** and **Bend shape** (Rim, Bezel, Radial). Standard is the kit's own look. In Hybrid and Frosted the tint is laid thinly over
  light glass on a light page and dark glass on a dark one, so words stay readable in any color. A change shows at once on every piece of glass,
  except the kit's switches and sliders, which have their own. The settings change what is glass: toolbars, tab bars, menus, the selection bar
  and the viewer. Controls on a page, dialogs with all that is in them, and the right-click menu are painted, whatever these say. Kept per computer, in a cookie.

**shadcn** is [shadcn/ui](https://ui.shadcn.com) as it comes: its neutral colours in light and dark, its sizes, corners
and focus rings (ADR-34). Nothing is restyled to look like the rest of the app.

- **Controls** are its Button, Toggle Group, Switch, Select, Input, Input Group, Checkbox, Slider, Tabs, Badge, Progress,
  Kbd and Tooltip. A filled button is near-black, or near-white in the dark; there is no blue.
- **Groups** are a Card with one Field per row. Notices are an Alert, lists are a Table, and an empty History is an Empty.
- **Sidebar** is its Sidebar, flush to the window. **Menus** are its Dropdown Menu, questions its Alert Dialog, other
  dialogs its Dialog, and Undo after a delete is a Toast.
- **What stays the app's own**: pictures, tiles, the filmstrip, the viewer's stage and the layout of each page. The
  viewer uses shadcn's dark colours in both themes.
- **Icons** are the app's, at shadcn's sizes.

## 3. Components

The design system ships live previews, in Classic, of: `Button`, `TextField`, `Segmented`, `Switch`, `Select`, `Group`,
`Disclosure`, `CommandBlock`, `Status`, `LogView`, `Notice`, `Alert`, `TabBar` (the phone's), `ThemeToggle`,
`ContextMenu`, and the gallery set `Thumbnail`, `SelectionBar`, `Toolbar`, `Lightbox`.

The desktop's shared controls are in `apps/desktop/src/components/ui`, and each draws itself in all three looks. Besides those above:

| Component | Use |
|---|---|
| `Checkbox`, `CheckList` | One box; a list of them that scrolls inside a group |
| `Slider`, `ProgressBar` | A value from a range; how far something is |
| `SearchField`, `FieldInput` | A search box with its shortcut; the bare field every text field is made of |
| `InputRow`, `SavedMark`, `StackedText` | A row with one field; "Saved" in a kept place; a hint as tall as its longest answer |
| `InfoTip` | The ⓘ that opens background text |
| `Sheet`, `LookDialog`, `DialogActions` | A panel over the page; a dialog in the shape of the look, with Cancel and its action |
| `DisclosureRow` (`components/download`) | The row that opens in place, as Options does. The design system calls it `Disclosure` |

The phone's are in `apps/mobile/src/ui`.

- The app's building block is `Group` (`apps/desktop/src/components/ui/group.tsx`): a rounded `sunken` box of rows divided by
  hairlines. `Row` puts a label (and one hint line) on the left and its control on the right; `InputRow` is a row
  with one field.
- Menus, dialogs, the account suggestions and the pop-up buttons come from **Base UI** (`@base-ui/react`) for
  focus and keyboard behavior, styled from the tokens. Everything else is native elements and small components of
  our own. Dates are the browser's own date field in Classic and shadcn, and the kit's reel of wheels (`GlassDateReel`) in Liquid Glass.
  There is no icon library. The shadcn look has shadcn/ui's components in
  `apps/desktop/src/components/shadcn`, and only that look uses them.
- Icons are inline SVG (24px grid, 1.75px stroke, round caps) in `apps/desktop/src/components/icons.tsx` with direct named
  exports, shadcn's in `components/shadcn/icons.tsx`. The drawings that both apps use are in `packages/shared/src/lib/icon-paths.ts`.

---

## 4. Information architecture

```
/            Download     the form, then the run it started (90% of use)
/library     Library      every account on disk, as albums or a list; `?view=` album, duplicates, storage, search, similar (§6.3)
/library/[account]        one account's media as a gallery
/new         New          posts nobody has seen yet, from every account (§6.3.5)
/favorites   Favorites    favorite posts from every account; the old address, `/library?view=favorites`, leads here
/history     History      past runs beside the chosen one
/history/[id]             one run: counts, settings used, command, log
/settings    Settings     tabs General · Downloads · Motion · Phones · Storage · Drive (`?tab=`)
/settings/videos          every processed video (§6.4)
/welcome     First run    library folder and sign-in browser
```

**Sidebar** (212 px, `side`, full height): the wordmark, with **Refresh** beside it, then Download, Library, New, Favorites and History, and apart under them **Updates**. Updates
opens a panel, not a page (§8, Updates menu): a chevron at its right end, after its count, says so, and while open it has the ground of a row under the pointer, not of the current page. Icons are `ink-2`; only the current page's is in the accent, on a `fill-2`
ground. At the bottom: `Get the desktop app` (in a browser only), the theme switch with its word and Settings. Below 768 px it is one row across the
top of the window that never wraps: only the open page keeps its name beside its icon.

**From any page.** `Ctrl+K` (also **Search…** in the page's right-click menu) opens **Search**, the Library's field in a panel: up to 50 accounts and
albums whose name has what was typed, those that start with it first, and under them the posts that match (§6.3.4). Arrows choose, Enter opens. It
opens and closes without any motion, as it is started from the keyboard. A link pasted outside a
field, or dropped on the window from another program, opens Download with its form filled in. It never starts by itself.

### 4.1 Refresh and auto sync

- **Refresh**: `F5`, the arrow beside the wordmark, or **Refresh** in the page menu. It reads the library and history from disk again in
  place, so scroll position, filters and selection stay.
- **Auto sync** (Library, an account, History): the page asks `/api/sync` for a short fingerprint every 4 s (2 s
  while a run is active), and at once when the window gets focus or a run changes. It reloads its data only when
  the fingerprint differs, so an unchanged page never re-renders. A hidden window does not ask. Files that arrive
  above what you are looking at do not move it, and covers that did not change do not blink.

### 4.2 Nothing moves by itself

Content moves only as the direct, immediate result of what the user did. An answer that arrives later (from the
server, the disk, the shell or the phone's PC) must not push anything.

- The window keeps the scrollbar's space on every page (`scrollbar-gutter: stable`), so a page growing past the
  window does not move it sideways. A full-screen viewer takes that space back through `lockPageScroll`; a dimming
  backdrop carries `data-scrim` so the space dims with it. Lists that scroll inside themselves keep it too.
- A late line has its place from the start: the account hint, the line under Download's buttons, the offline status,
  a run's progress and file name.
- Where a place would stay empty, the answer replaces text of the same size instead: "Saved" sits beside a setting's
  name, a cookie check answers with its advice on its row, as tall as the longest answer, a phone's permissions change the line
  under the title.
- A button the user presses to check something always answers, a pass included.
- A label that changes keeps one width (`SwapLabel`), and a sentence that follows a choice keeps the height of the
  longest (`StackedText`).
- A warning or result that can arrive at any time goes below the buttons it concerns, never above them.
- Rows that exist only in the desktop app are rendered on the server (`inDesktopShell`), not added after load.

`apps/desktop/e2e/shift.spec.ts` checks the main cases.

---

## 5. Screen spec: Download (`/`)

### 5.1 Layout

One column in the middle of the page, as wide as Settings' (600 px): the title "Download from an account", centred, the account field, one `Group` of rows,
the two buttons right under it, and **Recent**. Where Options is longer than the window the buttons stay at its bottom, on solid ground with a fade above, so Download is always there.

```
              Download from an account
   ┌ ⌕ @username                          [X ⌄] ┐
   ✓ On disk · 1,204 files, 3.1 GB
   ┌────────────────────────────────────────────┐
   │ Media                [All | Photos | Videos]│
   │ Posted                          [Any time ⌄]│
   │ Options                          Defaults › │
   │ Terminal command                          › │
   └────────────────────────────────────────────┘
             [Preview files]  [Download]
   Recent                              Show Library
   ▢        ▢        ▢        ▢        ▢
```

- The form fits a 1280 × 820 window without scrolling while the two rows at the bottom are closed (an e2e test
  checks it).
- **Every segmented control is one row from 640 px up.** A ragged wrap is a defect. `apps/desktop/e2e/pages.spec.ts` checks
  Download and Settings at 640, 1024, 1280 and 1440 px.

### 5.2 Sections and fields

| # | Part | Control | Default | Notes |
|---|---|---|---|---|
| 1 | **Account** | A large field (52 px) with the site's prefix (`@`, `bsky.app/profile/`, …) | empty | Accepts a handle or a pasted profile URL; a link from another site switches the site. Typing lists matching library accounts with cover and file count; picking one fills the site too. |
| 2 | **Site** | Pop-up menu inside the field | X | X, Instagram, TikTok, Bluesky, Pixiv, Reddit and Other URL. A site still in beta says `beta` beside the menu. **Other URL** turns the field into a link field; it takes any page, also of a site gallery-dl doesn't know (ADR-42). |
| 3 | **Media** | `Segmented`: All · Photos · Videos | All | "All" gets photos and videos in one pass where it can, else photos first and then videos (`inOnePass` in `command.ts`, ADR-29). |
| | **Posts · Stories · Highlights** | A `Switch` row each | Posts | Only on a site that has them (Instagram, TikTok). The last one that is on can't be turned off. Without a sign-in to use, the line under Stories turns red and says that Instagram needs one. |
| 4 | **Posted** | Pop-up menu: Any time · Last 30 days · This year · Custom range | Any time | Custom adds a **Between** row with two dates: the browser's own fields, or two date reels in Liquid Glass. Both ends are optional. |
| 5 | **Options** | A row that opens in place; its value reads "Defaults" or "n changed" | closed | See 5.5. |
| 6 | **Terminal command** | A row that opens in place | closed | See 5.6. |

**Recent** shows the five accounts updated last as square covers with "n new" or "Updated 3 days ago". Choosing
one fills the form; an account that came from a plain link opens in the Library instead.

### 5.3 Account hint states

| State | Text under the field (`small`) | Color |
|---|---|---|
| Empty or typing (debounced 300 ms) | — | — |
| Folder exists | `✓ On disk · 1,204 files, 3.1 GB, last run 3 days ago` | ink-2 |
| New | `New account · will create new_account/` | ink-2 |
| Invalid | `X handles are 1–15 letters, numbers or _` | danger |
| Reserved name | `"src" is a folder the app uses. Set another name under Options.` | danger |
| Run already active | `A run for this account is in progress.` with **View run** | ink-2 |

### 5.4 Where files go (decided automatically)

The form has no folder options. grabberX picks the layout when a run starts, on the PC, for both the desktop
and a paired phone:

1. The layout of the account's latest real run (a template set up that way keeps being used).
2. Otherwise what the folder on disk already looks like: by type, by type + year, year / month, or flat.
3. Otherwise by type: `<acct>/Image/…`, `<acct>/Video/…`.

Existing files are never moved. `Run again` and `Update` repeat the run's recorded layout. The command panel
shows the resolved `directory`, so what will be written is still visible. The gallery shows every file of an
account as one stream whatever the layout, so the choice has no effect on browsing.

### 5.5 Options

One row per setting, in this order. A changed value shows "Changed · Reset" after its hint, and the Options row
counts them.

| Control | Default | Maps to | Hint |
|---|---|---|---|
| Image size | **Original** | X: `-o extractor.twitter.size=["orig"]` (default already) | "Original is the full file that was uploaded." Hidden for sites without size variants |
| Include retweets | off | `-o extractor.twitter.retweets=false` | X only |
| Include replies | **on** (gallery-dl default, matches AGENTS.md) | `-o extractor.twitter.replies=false` only when turned off | X only |
| Stop when caught up | **on** for accounts already on disk, off for new | `-T 20` | "Stops after 20 files in a row are already saved." |
| Parallel downloads | 1 | N workers, each `--range i::N` (or `i:limit+1:N`) and its own `downloader.part-directory` | `Slider` with stops from 1 to 128 (`AT_ONCE_CHOICES` in `packages/shared/src/lib/at-once.ts`), the number beside it; on the phone it stops at what the PC takes. Enabled only for sites that do not limit requests (Bluesky, Other URL) and accounts whose resolved layout is by type or flat; otherwise it is off at 1 and the hint gives the reason. History shows "Parallel downloads: N at once" |
| Save metadata | off | `--write-metadata` | "Writes a .json file beside each file." |
| Overwrite existing files | off | `--no-skip` | The hint is grey while it is off and red once it is on, as every warning that depends on a switch |
| Cookies from | from Settings | `--cookies-from-browser firefox[:profile]` | |
| Min file size / Max file size | empty | `--filesize-min`, `--filesize-max` | "For example 200k or 5M." |
| Wait between pages | 0 s | `--sleep-request` | "The only setting that helps against rate limits." |
| Wait between files | 0 s | `--sleep` | "Slows downloads, not page loading." |
| Wait after rate limit (429) | gallery-dl default | `--sleep-429` | |
| Retries | 4 | `-R` | |
| Bandwidth cap | none | `--limit-rate` | "For example 2M." |
| Only the newest files | all | `--range 1-N` | Useful for a quick test |
| Folder name | account handle | overrides `<acct>`, needed for reserved names | |
| Proxy | empty | `--proxy` | |

### 5.6 Terminal command and actions

- **`CommandBlock`:** `code` text, one flag per line, each ending in a backtick (PowerShell's line continuation).
  Copy reads "Copied" for 1.5 s, announced politely. A download with more than one step shows a tab for each: photos and videos
  apart when they can't share a pass, stories, highlights. With parallel downloads a line below says how many processes run.
- **Actions:** `Preview files` (runs `--simulate`, lists what would download without writing anything) and
  `Download` (the page's one filled button). `Download` reads `Queue` while the account has a run.
- **Disabled reasons** show under the buttons once an account is typed: "Fix the account first", "gallery-dl not
  found, check Settings". With an empty field the field itself is the reason.
- While another run is going, a line under the buttons says what it is, with **Show progress**.

### 5.7 While a run is on screen

The form is replaced by the run, centered:

| Part | Spec |
|---|---|
| Cover | The picture that arrived last, before that the account's newest, 104 px, rounded |
| Headline | "Downloading username", "username is queued", "18 files saved", "username is up to date", "Download failed" |
| Detail | "You can leave this page. The download carries on.", the queue position, or what went wrong and what to do |
| Progress | `RunProgress` (packages/shared/src/lib/progress.ts): a thin accent bar and "about N min left" only when the total is known; speed over a 15 s window. The line of figures is centred like the rest |
| Counters | saved, skipped, failed (red when above 0) |
| Current file | The step, such as "1 of 2: photos", when there is more than one. The picture that came last is the cover, so no path is shown |
| Rate-limit wait | `Notice` (warning) under the actions: "Rate limited · retrying in 0:42 (2 of 4)" |
| Actions | Running: **Stop**, **New download**. Ended: **New download**, **Show in Library**, **Open folder**, **Run again** |
| Log | **Show log** opens `LogView` (280 px); open by itself after a failure |
| Arrivals | Saved pictures fill a grid underneath as they land; only new ones animate |

When a run ends and another is queued, the page moves on to it.

### 5.8 Component states

Hover, focus, selected, disabled and loading states for every component are defined in the design system.

- Focus is a 3 px translucent accent ring (`--focus`). A field inside its own box draws the ring on the box, so
  there is only ever one.
- Disabled controls are 40% opacity. A button never changes size while loading: a spinner covers the label.

### 5.9 Responsive

| Width | Changes |
|---|---|
| ≥ 768 px | Sidebar beside the page |
| < 768 px | The sidebar is a row across the top (§4) |
| < 640 px | Long `Segmented` sets become even grids; Recent shows three covers per row |

Touch targets are at least 40 × 40 px where the pointer is coarse; phones use the Android app (§8.1).

### 5.10 Edge cases and copy

| Situation | What the user sees |
|---|---|
| gallery-dl missing / wrong path | `Notice` (danger) above the title: "gallery-dl wasn't found at C:\tools\gallery-dl.exe." with **Set the path**. Download is disabled. |
| Browser cookies cannot be read | `Notice` (warning): "grabberX can't read Firefox's cookies. Close Firefox, or pick another browser in Settings." with **Open Settings**. The run still starts. |
| Cookies look signed out | `Notice` (warning): "Firefox cookies for x.com look signed out. Sign in to x.com in Firefox, then try again." The run still starts, since public accounts need no login. |
| Firefox not logged in to the site / cookies expired | Run fails with: "X asked for a login. Open x.com in Firefox, sign in, then run again." |
| Account doesn't exist or is protected | "This account doesn't exist or its posts are protected." |
| Rate limited, retries exhausted | "X is limiting requests. Wait about 15 minutes, or set *Wait between pages* to 2 s." |
| Date *From* is after *To* | Under **Posted**: "Start date is after end date." |
| Disk full | "The drive is full. 312 files were saved before it stopped." |
| Stop pressed | "Stopping", then "Download stopped". Partial `.part` files are cleaned up and the copy says so: "Stopped. Unfinished files were removed." |
| Second run for the same account | Download label changes to `Queue`. The run view says "Queued · 1 ahead". |
| 0 new files | "username is up to date" |
| Very long handle | Inputs never grow; the current file truncates in the middle. |
| Account gone or taken down | "This account is gone or was taken down. Updates for it are now paused." |
| The username belongs to another account now | "@name is another account by now, so nothing was added to this album.", and what to do: **Set account**, or another folder name. |
| Page without photos or videos | "No photos or videos were found on this page. Some sites show them only in a browser." |
| Site checks for a real person | "This site checks for a real person. Run it again on this PC, and pass the check in the browser that opens." (ADR-43) |
| Posts saved, stories not | "The posts are up to date, but not the stories: …" with the reason: sign in, too many requests, or not all of them given. |
| No stories now | "No new stories.", and that the account may have none, or that the site shows them only to someone signed in. |
| App closed during a run | "The app restarted during this run. Unfinished files were removed." |

The words a run ends with are in `packages/shared/src/lib/run-copy.ts`, for both apps.

### 5.11 Accessibility

- Every control has a name. `Segmented` is a `radiogroup` with arrow keys; the account suggestions are a combobox.
- `Ctrl+Enter` in the form = Download (shown in the button tooltip).
- Run status is announced through one `aria-live="polite"` region: status, step changes and rate-limit waits.
  Never per file.
- Color is never the only signal: failed has a word, a selected segment has a raised thumb.

---

## 6. Library (`/library`)

A gallery used one account at a time, like a drive tuned for looking at media. How files sit on disk is
grabberX's job (§5.4); sorting and filtering are done here.

### 6.0 Frame

- Library pages use the whole width beside the sidebar. There is no second sidebar and no breadcrumb.
- The window itself scrolls. The grid has no inner scroller, so virtualization, edge scrolling and sticky bars
  work.

### 6.1 All accounts

- Top row: **Search accounts and posts** (`/` focuses it from anywhere, Escape clears it): accounts are filtered as you type, and the posts that
  match stand under them (§6.3.4). Then **Sort accounts** (Last opened, Last updated, Most viewed, Name, Size), **Status** and **Site**, in Grid and in List,
  **Select**, **View as** Grid or List, and **More** (⋯). Sort and view are remembered (`localStorage`, key `grabberx.library`). In a narrow window
  the search and View as share the first row. Updating every account and `Check for updates` live in the sidebar's
  **Updates** (§8, Updates menu); the Library keeps `Update` only in each account's right-click and ⋯ menu and in
  the bar for selected accounts.
- **More** holds what is done now and then: **New folder…**, **Find posts**, **Duplicates**, **Storage**, **Tidy up single files…**, and in Grid how many covers
  go across, the taken one with a check mark. Tidy up opens its dialog only when there is something to move;
  otherwise the line under the title says that there is nothing.
- Title `Library` with "38 accounts, 21,661 files, 31.1 GB".
- **Most viewed** ranks accounts by how much they are opened, weighing how often against how lately. Each visit
  adds 1 to a score that halves every 21 days; visits less than 30 minutes after the one before are the same sitting
  and add nothing, so going in and out of an account while browsing counts once. An account opened ten times a month
  ago ranks below one opened five times this week, and an account nobody opens any more sinks by itself. Scores within
  a hundredth are equal; ties, including every account never opened, go by Last opened, then name. The PC keeps its
  scores in `gallery.json` beside Last opened, and the phone keeps its own (`prefs.json`), as it does Last opened, so
  each ranks by what is looked at on it. The rules are in `packages/shared/src/lib/view-score.ts`.
- `Check for updates` looks at every account without downloading, one at a time, and the Updates menu shows how it
  goes (counting stops at 100, shown as `100+`). Albums carry each account's count as a blue badge on the corner. An account leaves the list once a download is queued for it.
  While a site needs a rest the line reads "Checked 12 of 40. Goes on at 14:32, when X takes more requests." and the check
  goes on by itself. A download held back says why in the task list: "Waiting for X until 14:32", "Waiting for disk space".
- **Grid** (default): square covers of the newest post, and of a story only where an Instagram or TikTok album has nothing else (about 168 px, rounded), then the name and "n files"
  with "n new" in accent. **Covers per row** (beside the sort, remembered) is **Fit window** (as many 168 px covers as
  fit, the default) or 2, 4 or 6; Ctrl+wheel or a touchpad pinch over the grid steps 2, 4, 6, from Fit window to the
  nearest count that way. The cover under the pointer stays under it and the others FLIP to their places. Right-click, or the ⋯ button
  that appears on hover: Open, Update, Update settings…, Add files…, Open folder, Pause or Resume updates, Select, Rename…, Set account…, Download with options, Delete folder…. A folder with files of
  two sites has **Split folder…** first (below).
- **The site's tag** (ADR-49) is beside an account's name wherever accounts are listed: Grid, List, the Search panel, the pickers, Recent accounts and History. It is one of X, IG, TikTok,
  Bluesky, Pixiv, Reddit and Other in `ink-2` on `fill` (shadcn: a secondary Badge), says the site's whole name to a screen reader, and is never cut: a long name gives way. An album called `claude_instagram`
  only because another claude was here first shows **claude** and **IG**. Search finds it by both names. The account's own page has the folder's name as its title and the account in the line under it.
- **Set account…** opens a dialog with the Download page's account field, filled in with what is known, and Save. What is wrong is said under the field. When nothing says whose an album is,
  it stands in place of `Update` in the menus, as `Set account` in List's Updates column and in place of `Download…` in the Updates menu, and the album's page asks "Which account is this?" in a notice that
  can be closed.
- **Several accounts.** **Select** (Grid; List always has its check boxes), Ctrl+click on a cover or **Select** in its menu. A bar at
  the bottom says how many and has Select all, Clear, `Update`, `Update settings`, `Pause updates` (or `Resume updates` when all are paused),
  `Delete` and Done; Escape leaves. Deleting asks once for all of them, and one Undo brings them all back. What can't be done
  to some of them is said, and the others go on.
- **Paused accounts** are left out of `Update all`, the check's update button and automatic updates. A paused cover
  carries a `Paused` mark (pause bars, `warn` on the page's surface) in its top left corner, and a list row's status
  reads `Paused` in the same mark, so a paused account can't be missed now that updating lives in the Updates menu. Updating one by hand, alone or with others selected, still works. A run or check that finds an account
  deleted, suspended or taken down, and gets no file at all, pauses it by itself (`apps/desktop/src/lib/account-gone.ts`).
- **List**: checkbox (the kit's, as every checkbox in the app) · Account · Files · Size · Updates, and ⋯ per row, whose menu is the same as the grid's.
  A press on a column's name sorts by it, and a second one turns the order round; an arrow shows which. Files and Size are right aligned. A row under the pointer has a `fill` ground.
- `Update` starts a run with the account's saved settings, "Stop when caught up" on via `-T 20`, and a post-level
  cutoff at the newest stored post ID from `archive.sqlite3` for X, Instagram, Fapello, Pixiv and TikTok, or at
  the last full run's date for Bluesky and Reddit user pages, so both passes stop as soon as they reach
  already-stored posts, with the account's stories if its downloads took them (Settings → Downloads → **Stories in updates**); after a failed or stopped update it still bounds the retry by the last completed run's
  checkpoint, and only walks the full account when no complete run exists yet.
- `Update settings…` (also a button on the account's page) opens a small dialog, for one account or the selected ones. **What to get** has Posts, Stories and Highlights
  where the site has them, and All, Photos or Videos. It opens on what the account's updates take now. **Use this for later updates too** (on at first)
  keeps the choices, for automatic updates as well; off, they are for this one update. There are two buttons, **Cancel** and **Update**. With the switch on and nothing to
  update now, the button says **Save** and starts nothing. Where several accounts differ it says so and leaves each as it is until it is pressed. **How far back** is **All new** (at first), **Newest** (1, 10, 50, 200 or a number of files; counts files already here, and each media step can
  take that many), **Since** a date, or **Between** dates (either end may stay empty). It opens on the limit that is
  kept for the account, or All new. The update is built as `Update` builds it and then narrowed (`packages/shared/src/lib/update-limits.ts`):
  newest files is `--range 1-N` and keeps the stop at stored posts; a date window is `--date-after`/`--date-before`
  without that stop, so an older window is reached. A limited run never counts as covering the whole account, so the
  next `Update` still bounds itself by the last complete run. **Ask me after the first file** (on by default; hidden
  for one file) makes the Updates menu ask, once the run saves its first file, "First file from X is in" with `Stop
  here` and `Keep going`. The ask is kept in the window's storage, so a reload doesn't lose it; a run that ends first
  is let go without asking.
- **Mixed sites.** A folder that holds files of two sites is updated for one of them only. Its cover has a **Mixed** mark in the top left corner, its
  row in List says **Mixed sites**, and a notice on the Library and on the album's page says which sites and can be closed. Each opens the
  **Split** dialog: it looks through the folder first, says what stays and what moves ("Moves 412 files (1.1 GB) · 3 runs."), and lets each new
  folder be named. **Split folder** moves the files with their part of the archive and history, so nothing is downloaded again, and a message says what went where.
- `Delete folder…` asks first, naming the folder, its files and their
  size, then moves the whole folder to the Recycle Bin. A bar offers Undo for 8 seconds. It refuses while a run is
  queued or running, when the folder is bigger than the Recycle Bin has room for, and on a drive without one; the
  reason shows in the question and nothing is deleted. Copies on Google Drive go to Drive's trash as after any delete (§8, Google Drive). An account that
  is only on Drive has **Delete from Google Drive…** instead, which moves its files to the trash there.
- `Rename…` opens a small dialog. It refuses while a run is queued or running for either name, and when the target
  exists; favorites and history follow the folder. A bar offers Undo for 8 seconds, on the phone too.
- **New folder** (in the Library's **More** menu, and on the empty Library) is §6.2.2.
- Accounts are top-level folders that contain `archive.sqlite3`, so app folders never appear.
- Empty: one sentence and the account field itself with **Download**, and **New folder** beside it. Every empty page has its sentence and its one action
  together at the start of the content, never an action in a far corner.

### 6.2 One account (`/library/[account]`)

One flat stream of every file in the account, whatever folders hold them (dot folders and links are skipped).
No folder browsing.
`?file=<path inside the account>` opens the viewer on that file, so a reload keeps the place.

- **Header.** `‹ Library`, the folder name as title, `Update` (filled; the same run as the
  Library's Update; reads `Queued` or `Running` while the account has a run), `Update settings` (§6.1) and ⋯ with **Open folder**, **Add files…** (§6.2.2) and,
  last and after a line, **Delete folder…**. Then a meta line: files, size, site,
  "Updated 3 days ago". Opening an account whose last check is old for it asks the site by itself, and "12 to download"
  takes the place of "Updated …" when there is something. Nothing is downloaded.
- **Toolbar**, sticky at the top of the window (`paper`, `line` below): **All · Posts · Stories** (only in an Instagram or TikTok album that has both; Posts at first, and
  highlights count as stories; an album of stories alone hides nothing). **Show** All · Photos · Videos · Favorites. **Sort by** Newest · Oldest. **Thumbnail size** Small · Medium · Large (rows of about 128, 196,
  280 px; 120 px when the grid is under 520 px wide). **Select**. The size is remembered; Show and Sort start at
  All and Newest. In Liquid Glass it is one row: the order is one icon button that turns it round, Show is icons, Select is the word, and there is no Thumbnail size: Ctrl+wheel or a pinch over the grid
  changes it, or **Larger** and **Smaller thumbnails** in the right-click menu (which every look has).
- **New since your last visit** is the first section while Show is All and Sort is Newest and files were added
  after the account was last marked seen, with **Mark all seen**. Those posts do not repeat further down. Added
  means created on this PC. The mark starts when the gallery first runs, so an existing library is not all new.
- **Month sections** ("November 2026", `title`), newest first. The date is the post's where the file name
  encodes it (X, Instagram, TikTok links), otherwise the file's modified time. A downloaded file's time is often
  the server's, not the post's, so the name wins. An Instagram carousel and a TikTok photo post stack into one
  tile. The site that decides how names are read comes from run history and is remembered when history is pruned.
- **Tiles** are justified rows, one per post. Files of one post stack: the first is the picture, with a badge top
  right (stack glyph, count). Settings → General → **Group a post's files** (`groupPosts`, on by default) turns
  stacking off: every file is its own tile, a post's files still side by side, and a favorite still marks the post.
  The Android app has its own switch. A video has a badge bottom left (play, length) and a 3 px bar along the bottom when
  partly watched. A favorite star bottom right shows on hover and focus and stays when on. In select mode a
  chosen tile has the one mark of both apps, in the Library too: a 3 px accent ring inside its edge, a round accent tick bottom right, and the picture at 0.94. The star hides. Only rows near the viewport are rendered.
- **Month rail** (from 1024 px, 112 px, sticky on the right): years, then months with a bar proportional to the
  month's posts. The month in view is bold with an `ink` bar. A click jumps there. Hidden for fewer than two
  months.
- **Select mode.** Select button, `S`, `Ctrl+A`, `Space` on a tile, Ctrl/Shift+click, the context menu, or
  press and hold (§6.5). A tile selects every file of its post; counts name files. The bar sticks to the bottom:
  count and size, Select all, Clear, Favorite, Add to album, Download, Delete, Done (in an album also Remove from album). A mouse drag draws a rectangle that
  selects every tile it touches, whether or not select mode was already on, and scrolls near the edges; starting
  on a selected tile deselects. A finger drag selects the run of tiles from where it began. Esc leaves.
- **Right-click** (the app's `ContextMenu`). One tile: Open, Add to or Remove from favorites, Add to album…, Open with default
  app (desktop) or Open in new tab, Show in folder or Open account folder, Download, Copy image, Copy path,
  Select, Delete. For a stacked post, Download, Copy paths and Delete cover all its files and say how many.
  Several selected: Add n to favorites, Add n to an album…, Download n files, Copy n paths, Clear selection, Delete n files.
  On the empty ground: Select all, Select files (or Leave select mode), Larger and Smaller thumbnails, Download all, Open account folder.
- **Keyboard.** One tile takes Tab. Arrows move (up and down keep the column), Home and End jump, Enter opens.
  Esc in the viewer returns focus to the tile.
- **Download.** One file downloads as itself. Several stream from `/api/media/zip` as one stored zip (at most
  4 GB and 65,535 files). Two files with the same name keep their folders inside the zip.
- **Delete** asks first: "It moves to the Recycle Bin. grabberX still remembers it in the archive, so a later
  update will not download it again." A selection names the count. From source, files are deleted for good and
  the dialog says so. The archive is never touched. After a delete that went to the Recycle Bin, a bar at the
  bottom of the window ("Deleted 3 files", **Undo**) stays 8 s, longer while the pointer is on it, and sits above the
  viewer too. Undo puts each file back where it was, with its favorite and resume point; a file whose place is taken
  again, or that is no longer in the bin, stays in the bin and is counted. From source there is no bar.
- **Empty.** "No files here yet." with a link to the Library. A filter with no match: "Nothing matches this
  filter. Choose All to see every file." An unknown account: "That account doesn't exist." A folder whose name grabberX can't use
  (made in Explorer, with commas for example): the page says so and has **Rename…**. Such a folder never stops the rest of the library, search included.
- **Thumbnails.** 480 px WebP from `/api/media?...&thumb=480&v=<version>`, built ahead by the warmer, cached by
  size and modified time. Image sizes and video lengths come from the per-folder index, so rows are right on the
  first paint; `/api/media/dims?account=…&all=1` fills the rest.

### 6.2.1 Singles (`/library/Singles`)

One tile for every link that gave a single file (ADR-44). Inside, the files are grouped by website, as Favorites are by
account: a title with the website, such as **example.com**, and its count beside it in quiet text ("2 files"). Websites are in order of name, and
**Website not known** is last. Show, Sort and the thumbnail size work as in any account; Sort orders the files within each website. The tiles have
nothing drawn over them that others don't, and say the website to a screen reader. There is no "New since your last visit" section: the
first title has "n new" and **Mark all seen** at its end instead. The Library's line of tools has **Tidy up**: a dialog that lists the older folders with one file,
says what happens to them, and moves nothing until **Move n files**.

### 6.2.2 Your own files

**New folder** opens a dialog with **Folder name**, **Linked to an account** (off), **Photos and videos**, **Cancel** and **Save**. With the
switch on, the Download page's account field shows under it, with its choice of website. Files are chosen, chosen as a folder, or dropped; what
isn't a photo or video is left out and counted. **Save** needs a name, at least one file and, with the switch on, an account.

- An account that is in the library already, however it is written, is refused under its field: "@alice on X is already in your library, in
  "alice". Add your files to that folder instead."
- While files are added the dialog shows how many of them are done, with Stop in place of its buttons. What was added stays, and a new folder that
  got none of its files isn't kept.
- **Add files** (an account's header, and Add files… in its menus) takes the same files into any folder, Singles too. It has to wait for a
  download in that folder.
- Files are copied and keep their names. A file that is there already, under any name, isn't added again; one that only has the same name gets "(2)".
  Its place in time is the date inside the file (a photo's EXIF, a video's own), else when it was last changed.
- A folder without an account says "Your own files" where others name a website, and has no `Update`. A linked one is updated as any other.

### 6.3 Favorites (`/favorites`, in the sidebar)

Favorite posts from every account, one section per account (handle linking to it, file count), with the same
tiles, viewer and menus. Removing a star removes the tile; while the viewer is open it waits until the viewer
closes, so `L` can put the star back. A selection may span accounts for Favorite, Delete and Copy paths; several
files download as one zip from one account only ("Choose files from one account to download them together.").
Empty: "No favorites yet. Press the star on a photo or video to keep it here." Favorites, seen marks and resume
points live in `gallery.json` in the state folder, never in media folders or the archive.

### 6.3.1 Albums (`/library?view=album&id=…`)

The user's own albums: named lists of posts from any accounts. Their tiles come first on the Library's covers
(a stack icon, the name, "12 posts"); the Library's search matches their names too. **Add to album…** is on a
tile's menu, on the menu of a selection ("Add 3 to an album…") and in the selection bar. It opens a dialog listing
the albums (a click adds to one) with a **New album** field under them ("Make album" starts it with the chosen
posts). Names are one line, at most 60 characters, and no two albums share a name, whatever its case.

An album's page has the name, "n posts", **Rename** and **Delete album**, then the Favorites grid: one section per
account, the same tiles, viewer and menus, plus **Remove from album** on the menus and the selection bar. Deleting
an album asks first ("Only the album goes. Its files stay in their accounts, and favorites stay as they are.").
Empty: "Nothing in this album yet. Select files in any account, then choose Add to album." A gone album: "That
album doesn't exist anymore." Albums live in `gallery.json` with the favorites, keyed by account and post key, so
they follow an account rename and lose a file's own entry when it is deleted.

### 6.3.2 Duplicates (`/library?view=duplicates`)

Reached from **More → Duplicates** in the Library. "Find duplicates" (then "Look again") checks every local file
of every account in the background; the line under the title says where it is ("Checking 1,204 of 8,000 files…")
and then what it found ("3 groups among 8,000 files. Deleting the spares frees 412 MB." or "No duplicates among
8,000 files."). That line always holds one line, so nothing below it moves.

- **Same file**: the same size and SHA-1.
- **Same picture**: photos whose difference hashes (dHash) are at most 4 bits apart, the same photo saved again at
  another size or quality. A group with both is a "Same picture" group. A plain or smooth picture hashes to
  nearly all zeros whatever it shows, so such photos only match as exact copies.
- **Same video**: one video saved again at another size or quality. Its length must be the same, and so must four moments
  of it, but for one that may fall on a cut. Only videos with a twin in length and shape are looked at.

Each group lists its files as squares with the account and "1200 × 800 · 2.1 MB". The one to keep is ringed with
**Keep** on it: the most pixels, then the largest file, then the one that came first. A click on another picks it.
**Delete the other one / the other 3** asks as any delete does and moves the rest to the Recycle Bin (from source:
deletes them), through the same path as the gallery, so favorites, albums and Drive follow. Sixty groups show at
once, then **Show more groups**. Fingerprints are kept in `fingerprints.json` in the state folder by file version, so
a later scan reads only new or changed files.

On the phone, **Duplicates** in the Library's ⋯ menu opens the same finder: the PC does the looking (`duplicates.scan`
through `/m/api/act`, progress from `GET /m/api/duplicates`), and the phone shows the same line, groups and **Keep**
ring, three squares across, with the account and "1200 × 800 · 2.1 MB" under each. **Delete the other one / the other 3**
asks and deletes as the gallery does, with Undo, and a file the phone keeps a copy of loses that too. It needs
"Can delete and rename". Away from the PC it shows what the PC found last, less the files that are gone since, and a delete waits for the PC; **Look again** needs the PC (ADR-63). Thirty groups show at once, then **Show more groups**.

### 6.3.3 Size by account (`/library?view=storage`, and the phone's By account)

Reached from **More → Storage** in the Library, and from **Size by account** in Settings → Storage. A line says what
the library takes, and one link, to Settings → Storage, is where grabberX's own copies have their limits and **Clear** (§8.4).
**Accounts**: every account, largest first, with photos and videos counted and sized, a bar against the largest, and its
total; files only on Drive are counted apart and take nothing.

On the phone, Settings → Phone → **By account** opens **On this phone**. It stays apart from Storage (§8.4) because it can
delete what the phone downloaded itself, which nothing in Storage may do: a
switch **Mark photos on this phone** (`phoneBadge`, on by default) and every account with something saved here,
largest first, with what it keeps (downloaded here, only here, kept) and its size. Tapping one opens a menu:
**Open album**, **Free up** (this phone's own downloads the PC also has), **Keep album on this phone…** or **Stop keeping
every file** and, in red, **Delete … only here**
(asks first: nothing else has them).

### 6.3.4 Search for posts (`/library?view=search&q=…`)

The Library's search and `Ctrl+K` show the posts that match under the accounts, once there are any. Where neither has a match one line says so: `Nothing matches “zebra”.` Enter in the Library's field, or the row for the posts, opens all of them here. Words match the caption; `2025`, `2025-03`, `2025-03-14`, `march 2025` and `2025-01..2025-03` match when the post
was made; quotes make a date a word. Results come as Favorites do, one section per account, the newest 500 posts at most.
The line under the field counts them, and says when captions are still being read. With no captions saved at all, the
empty page has **Captions of older posts** with **Get captions** (§8).

On the phone the Search screen finds posts too: its field reads **Accounts, words, dates**, and the row **Posts with “…”**, or
Search on the keyboard, opens them in a grid. The phone answers a date by itself; words go to the PC while it answers, and to the phone's own copy of the captions away from it.

### 6.3.5 New (`/new`, and the phone's New)

**New** answers "is there anything new?" in one place. Looking for updates and what runs are in the sidebar's **Updates** alone (§8). The page is every post with a file that came after it was last seen, from all accounts, newest first, or
"Nothing new". `Update` on an album stays for that album only. The line under the
title counts posts and accounts. **Arrange by** Date or Account. Three things make a post seen: it came on screen in the viewer, it became a
favorite, or the user marked it. Scrolling never does, and neither does taking a favorite away.

**Mark as seen** is in the bar of the selected posts, and on the PC in a tile's menu too. **Mark all seen** has an **Undo**.
A post that was seen leaves the count at once and stays where it is until the page is opened again: nothing leaves under the user's
eyes. Opening an account's own page marks that account, as before.

On the phone, **New** is a button at the top of the Library with its count as a badge (`countMark`), beside **Updates** with its own (§8.1). What the phone downloaded itself is in it at once, before the PC has it. **Mark all seen** is in the line of the grid's filter and sort,
as an icon where its words don't fit, and as glass in Liquid Glass. The PC says what is new, so a post seen on one side is seen on the other;
what is seen while away is told later.

### 6.3.6 More like this (`/library?view=similar&account=…&path=…`)

In the menu of a file, in the grid and in the viewer, on both apps. The file stands at the top, and under it up to 120 photos and
videos that look like it, from every account, the most alike first. A video goes by its poster. The other files of its
own post are left out. The first time, every picture in the library is looked at once; the line under the title says how far it is
("Looked at 1,204 of 8,000 new pictures…"), and **Look again** takes in what was read since. The page never changes by itself.
A little model on the PC does this; no picture leaves it (ADR-54). The phone asks the PC, and compares by its own copy of what the model made of each picture while the PC is away (ADR-63).

### 6.4 Viewer

- `stage` ground. It walks every file in the grid's order, a post's files together. Header: the date and
  the account ("Nov 20, 2026 · aurora"), then "4 of 146" in the quieter ink, and "2 of 4 in this post" for a stack; the file's name is in Details. Actions: Favorite (`L`, applies to the post), Download, Details (`I`),
  Slideshow, Fullscreen (`F`), Show in folder and ⋯ (Copy path, More like this and the rest), then Delete with 24 px of its own, and Close at the far right. A tooltip comes after 400 ms, the next ones at once.
- Fit to screen; scroll or pinch to zoom, double-click a photo for 100 percent, drag to pan. Arrows move, `R` jumps to a
  random file, `F` fullscreen, Space plays a video, `+` and `-` zoom, `0` fits the file again, Delete asks to delete it, Esc closes.
- **Filmstrip** under the stage: files 56 px high, 2 px apart inside a post and 12 px between posts, the current one
  ringed and centred. A click jumps. It scrubs: swipe on a touch screen or trackpad, or drag with the mouse (it keeps
  its momentum); one mouse-wheel notch is one file, and a wheel that spins gathers pace to four files a notch. While it
  moves the stage shows thumbnails, no bigger than the pictures they stand in for.
- **Video player.** No native controls: zoom transforms only the picture, so the control bar (play, ±5 s, seek,
  time, mute, volume, Loop, Autoplay, smooth motion, speed, fullscreen) never scales. It is the same bar in and out of
  fullscreen, so whatever can be set for a video can be set in both. Double-click or double-tap on the left or right third
  skips 5 s; a single click or tap plays or pauses. Autoplay, volume and mute are remembered (`localStorage`
  `grabberx.video-player`).
  - **Scrubber.** It shows what is loaded, says the time under the pointer and while dragged, and takes a press over 24 px.
    Only it is drawn again as a video plays.
  - **Speed** opens a panel over the bar: 0.5×, 1×, 1.5× and 2× to press, and a snapping slider for every speed (0.1×, 0.25×,
    then every 0.25× to 3×; double-click resets to 1×). A press outside closes it. The speed is held across files of one
    viewer.
  - **States.** A wait of half a second puts a spinner over the picture. At the end Play turns into **Play again**. A video
    that can't be played says so on the stage, with play, skip and seek off.
  - **Tooltips** are above the buttons and show the key where there is one (Space, F). Sliders sit on the centre line of
    the buttons beside them.
  - **Classic** is Apple's player: the scrubber with its times at the ends, under it Play larger in the middle, volume at the
    start, and the choices and fullscreen at the end. In fullscreen it is a panel in the middle of the bottom edge. The
    volume slider comes out from its button when pointed at where the bar is narrow.
  - **Liquid Glass** is one row of capsules under the picture (over it in fullscreen), the scrubber with its times the longest; under 896 px the
    scrubber has a row of its own. They are plainly see-through, not glass: the kit pictures what is behind it once, so over
    a playing video it would show an old frame or draw the viewer again for every one. The sliders' thumbs are glass.
  - **shadcn** has the scrubber across the top, then Play at the start with "0:42 / 2:01" and the volume, which comes out when
    pointed at, and the choices at the end. In fullscreen it lies on a fade to black.
- **Room for the file.** In a window at least 768 px wide and 720 px high the file lies between the controls, with a border round it, and nothing covers
  it. In a smaller one, and in fullscreen, it has the whole window and the controls float over it on a short, faint shade. The file keeps its place and
  size when the controls go.
- **The controls go** after 3 s with nobody there, for photos and videos, playing or paused, in a window and in fullscreen, and at once when the mouse leaves the window. The
  mouse on a control, a drag, an open menu or the details keep them. Any move, key, scroll or press brings them back. An action's result goes by itself after 5 s.
- **Fullscreen video** collapses everything but the picture and its control bar: no header, filmstrip, details
  panel, resume line or status row (the row returns only to report an action). Previous, Next and the keyboard still
  work, and a photo keeps the full viewer. The bar hides after 3 s without the mouse, unless the mouse is on it or
  something it opened is up. It is the whole page that goes fullscreen, never the `<video>`, as right-click menus,
  questions and tooltips are drawn outside the viewer and would not be seen. The phone viewer does the same with its header, filmstrip and action bar,
  and swipe up does not open details there; its bar has **More options**, the viewer's own menu, and stays while that is open.
- **Smooth motion** is a toggle in the control bar, remembered with the player's other choices. The arrow beside it opens
  **Motion settings**, the phone's menu with the phone's icons: Smooth motion, Algorithm, Method (for open-svpflow) and
  Frame rate, each with its value under its name. The last three open a page of their own in the same menu, with **Back**
  at the top; a choice applies at once, turns smooth motion on and leaves the menu open to compare. The menu is drawn
  inside the bar so it works in fullscreen too: solid and dark, made of the kit's `GlassMenu` parts with no glass, on each
  look's own panel. Smooth motion adds frames so
  a video moves more evenly, keeps the position and play state, and holds the current picture (or smoothed stream, when
  changing speed or algorithm) until the replacement is ready. With open-svpflow and **Match playback speed** on, slow
  motion gets more frames and sped-up video fewer. A video already at the chosen rate plays as it is, and one larger
  than **Picture size** is scaled down to it first. A file that is only on Drive can't be smoothed. On the PC, the
  frame rate **VSync (screen rate)** matches the screen the window is on, and follows the window to a screen with
  another rate.
- **Saved and processed videos** (PC, ADR-24). A smoothed video is kept, so it plays at once the next time. While a saved copy plays, **Download** asks which file:
  the smoothed video or the original. Settings → Motion lists the first three processed videos; with more, **View all N
  videos** opens the whole list on its own page (`/settings/videos`), whose back link returns to Motion.
- **Resume.** The position is saved while playing and on leaving, and cleared in the first 5 s or the last 5
  percent. A resumed video says "Resumed where you left off" with **Start over**.
- **Details:** posted, caption, account, dimensions, size, file, path, link to the post. Caption, date and link come
  from the post's own metadata when gallery-dl saved it (**Save metadata**, `<file>.json` beside the file), else the caption
  from what the download noted down (ADR-53) and the date and link from the file name. A link is kept only when it points at the post
  on its own site.
- **Slideshow:** 4 s a photo, a 500 ms dissolve, round to the first after the last. It waits while zoomed or a delete
  is asked, and on a video until it has played to its end (unless Loop is on). Delete ends it.

### 6.5 Press and hold to select (desktop and phone)

| State | Pointer | Gesture |
|---|---|---|
| Browsing | Touch, pen | Hold **500 ms** while moving no more than **10 px**: select mode starts with that tile selected, and dragging on extends the range. Moving sooner scrolls. The tile shrinks slightly while the hold is pending, so the wait does not read as lag. |
| Browsing | Mouse | The same hold, or press and drag past 6 px, which starts select mode without waiting. |
| Selecting | Touch | **No wait.** A drag that starts mostly sideways selects; mostly up or down scrolls; a tap toggles. |
| Selecting | Mouse, pen | No wait: drag past 6 px. |

**Longer hold (phone).** A video's tile held still on to **1 s** in all plays a muted preview over the dimmed grid
while the finger stays down. Select mode has already started at 500 ms; lifting the finger closes the preview and
puts select mode back as it was before the hold, so a hold meant for the preview selects nothing. Moving past 10 px
instead closes the preview and goes on as the selecting drag it would have been. Photos have no preview.

500 ms and 10 px are the iOS long-press defaults; Android's default is 400 ms. Apple Photos selects by sliding
in Select mode, with no hold. A timed hold while already selecting (previously 75 ms on the phone) cancelled
quick slides and caught scrolls that began with a pause. A drag that reaches the top or bottom edge scrolls.

### 6.6 Safety

Every path is resolved inside the account folder. `..`, absolute paths, reserved folders, other accounts,
symlinks that leave the folder and non-media extensions are refused.

A whole folder is only ever moved to the Recycle Bin, never deleted for good (ADR-35). It has to sit directly in the
library and hold grabberX's archive, so a folder that grabberX didn't make can't be deleted from here.

**Remove empty accounts** (Settings → General, off by default) moves an account's folder to the Recycle Bin with its last
photo or video. The message says so, and Undo brings back the files and the folder. A folder with anything else in it,
a running download or files that are only on Google Drive stays.

### 6.7 Motion (desktop and phone)

Apple Photos is the reference: motion follows the finger, carries its velocity, and settles with a small overshoot.
Only `transform`, `opacity` and `clip-path` move; `will-change` is set for the length of a
flight only. Tokens: design system `tokens.json`, group `motion`; code: `apps/desktop/src/lib/motion.ts`.

| Motion | Behaviour |
|---|---|
| Open | The tile's square crop unfolds into the full-fit frame (transform plus `clip-path`, no squish) on the opening spring, 0.92 damping and 0.24 s response, the same in both apps. The backdrop fades in (ease-out) and the bars follow after 60 ms, in 160. It flies from the tile's cached 480 px thumbnail and draws the real file over it as soon as that is decoded, mid-flight, so it lands sharp, and everything that takes room around the stage is there from the first frame (a half-watched video's "Resumed" line too). Pressing a tile starts that decode. The real tile is hidden for the flight. Videos use their poster. Closed while it still opens, it turns round where it is, with the speed it has. |
| Close | Esc, Close, Back (Android gesture or button) and swipe down all take one exit, and every bar (the video bar included) fades out with it: the picture flies to wherever its tile is now, scrolling the tile into view first (its position comes from the layout, so a virtualized tile works). With no tile (reload on `?file=`, a favorite that left the list) it fades with a slight scale. |
| Drag to dismiss (phone) | The photo follows the finger and shrinks toward 0.8 while the backdrop fades; the bars and the neighbouring files are hidden for the drag. It closes when the distance plus 0.15 s of the finger's speed is over 140 px, unless the finger was going up again; either way the spring starts with that speed. |
| Swipe between files (phone) | The settle starts at the release speed (180 to 380 ms), measured from the touch events' own times so a busy frame does not drop it. A touch during the settle catches it where it is and commits the file it was heading to. Both ends resist progressively (rubber band). The next file crossfades from its thumbnail to the full image only once the full image is decoded off the main thread; the thumbnail stays under it until the fade ends. A video keeps one source, so landing on it never reloads it. The filmstrip glides. |
| Zoom | Pinch and drag may pull past 1x, the maximum and the edges, and are eased back on release. A released pan glides on with the finger's speed and stops softly at the picture's edge; a touch catches it. A mouse wheel eases toward its target (120 ms time constant) around the cursor; a trackpad pinch is not smoothed. Double tap or double click is a 250 to 400 ms spring. |
| Open and leave an album | The pictures on a Library card fly from the card into their own tiles in the album (zoom spring, transform and `clip-path`), while the rest of the page fades in. Coming back, the tiles on screen fly into the card's cells; a cover with no matching tile only eases from 1.06. Nothing grows to the window. Without a tapped card (reload, deep link) the page only fades. Card order changes (sort) FLIP. |
| Grid reflow | Column or size change, filter, sort, delete, and unfavoriting in Favorites move the tiles from where they were (one FLIP mechanism for both grids). Only drawn tiles move; tiles entering the window fade in. A window resize does not animate. A size or column change keeps the tile in the middle of the window where it was. |
| Pinch the phone grid | Two ways, Settings → General → **Pinch to zoom**. **Live** (default): the grid scales with the fingers, every tile in sight moving between column counts, and settles where it is let go (a quarter of the way is enough). **Fade**: nothing follows the fingers; once they have spread or closed 1.3x the grid fades through to the next column count (out over 110 ms, in over 220 ms from 92 percent size), with a haptic tick, and a pinch that goes on takes the next step. Both keep the tile under the fingers there, in albums and in the Library's covers. Ctrl+wheel, and a trackpad pinch, step the desktop size Small, Medium, Large, and the desktop Library's covers 2, 4, 6. |
| Desktop prev/next | No slide. The picture on screen is held until the next one is decoded (at most 700 ms), then dissolves over 120 ms; a neighbour already decoded, or a held key, swaps at once. Two files on each side are decoded ahead. A two-finger sideways swipe steps once. A slideshow dissolves over 500 ms. |
| Menus and dialogs | Every desktop menu grows out of the corner it hangs from: scale 0.97 to 1 and a fade in 150 ms, ease-out. A menu opened from a button hangs under it, and a second press closes it. Dialogs do the same in 220 ms, in every look; Liquid Glass's no longer go past their size. Exits take 110 ms, ease-out, and either way turns round from where it is (`usePresence`). Springs are for what a hand moves. Search (`Ctrl+K`) has no motion. One question has one design: `ui/alert.tsx`, dark in the viewer. On the phone, Classic's menus, confirmations and prompts are bottom sheets on the sheet spring, which slide back down to close; Liquid Glass and Material have their own (§8.2, §8.3). Inline confirmations (History) fade in. |
| Chrome | The phone menu and details are bottom sheets (slide up, scrim fade, drag down to dismiss); the photo shifts up for details and the stage never resizes. The selection bar slides in as the tab bar slides out. Check marks pop, a selected tile shrinks to 0.94 and keeps its ring, the favorite star and badge pop when switched on, the zoom pill and skip cue fade. Desktop details and the delete box fade in. |

**Reduced motion.** `prefers-reduced-motion` removes every flight, slide, scale and spring. Opacity and colour still change, in 120 ms, so what
changed can be seen (the global rule in `globals.css`); scripted motion goes through `animate()` in `apps/desktop/src/lib/motion.ts`, which keeps only an opacity
change (at most 120 ms) and otherwise finishes at once. Opening and closing then crossfade in place.

## 7. History (`/history`, `/history/[id]`)

- **List** (320 px column, its own scroll): title, **Search** by account, a status filter (All, Done, Failed,
  Sign-in when any run needs one, Stopped), then runs grouped under Today, Yesterday, Earlier this week and by
  month. A row is the account's cover, its name, one line of outcome ("18 saved", "Nothing new", "Failed after 3
  saved" in red) and the time, written as everywhere in grabberX: "Dec 10, 09:14", with the year once it is another (`dayLabel` and `momentLabel`). On the chosen row everything has one ink. At the bottom: `Retry failed (n)` and `Clear history`, which asks first. It removes every
  run that is over, however it ended, and says so; runs that are going or waiting stay, and so do the files. A record Windows doesn't let go is
  counted in the answer.
- **Chosen run** (the newest when the address names none): cover, account, start and duration; a red box with what
  went wrong and what to do; a group with Saved, Already in library, Failed, Media and Started by; folds for
  **Settings used**, **Command** and **Log** (open after a failure); then **Run again**, **Open folder** and
  **Remove**.
- Below 768 px the list fills the page, and a chosen run replaces it.

## 8. Settings (`/settings`)

Six tabs, kept in the address (`?tab=`), moved between with arrow keys. A red dot marks a tab that
needs attention (unreadable cookies, gallery-dl not found). Each setting saves as it changes, with a quiet "Saved" beside its name.
Content is one narrow column of groups. A hint is one line, under 60 characters, and only where the name can't say it; the rest is behind ⓘ.
What kind of files is always **All · Photos · Videos**, in that order (`MEDIA_OPTIONS`).

| Tab | Groups |
|---|---|
| General | Appearance (System, Light, Dark), Look, Library folder, Group a post's files and Remove empty accounts · **Glass**, in Liquid Glass only (§2.1) · **Sign-in** (Cookies from, Browser profile, `Check cookies`) · **Favorites and albums** (below) · **Window**, desktop app only · **About**, with updates and logs |
| Downloads | **New downloads** (Media, Runs at the same time, Runs kept in History, Keep free on the disk) · **Automatic updates** · **Stories** (Stories in updates: As downloaded, Always, Never) · **Captions** (save captions, on by default; **Captions of older posts** with **Get captions**, which asks the sites for posts saved before, one account at a time, and downloads no file) · **Request limits** (Update quiet accounts less often, Check X accounts with a List) · **gallery-dl** (path; version with `Check` and `Check for updates`) |
| Motion | Smooth motion: `Engine` (open-svpflow, LSFG, RIFE), `Frame rate` (with `VSync (screen rate)`, whose line says the screen's Hz), `Picture size`, `Match playback speed` and the engine's own rows (LSFG: `LSFG version`, 3.1 or 4, right under the engine, whose line says what the version is good at, or in red that this copy of Lossless Scaling hasn't got it; `Motion detail`; `Performance mode` with 3.1 only; `Lossless.dll`. RIFE: `Motion detail`, Auto or the largest picture motion is looked for in) · **Processed videos**, each with its poster, which turns to colour as far as processing has got, and **Stop**, or **Download** and **Delete** (three at most, then **View all N videos**) · **Smoothed video cache** (save smoothed videos to cache, finish skipped videos in the background, cache videos at other speeds, days; the limit is in Storage) · **All open-svpflow settings** opens every option by group, extra parameters and `Reset all settings`. An option left at Auto follows the quality. |
| Phones | Sharing switch and auto-off · paired phones · **Pair a phone** |
| Storage | What grabberX stores besides the library, its limits and **Clear** (§8.4). Links to the old Offline tab (`?tab=offline`) open it. |
| Drive | **Google Drive (Experimental)** (below) |

**First run (`/welcome`).** One group, the library folder and the browser to sign in with, then **Continue**.

**Window → "Start grabberX with Windows"** (off by default). Windows keeps the choice, so Task Manager's Startup page
and this switch always agree. At sign-in grabberX comes up in the tray without a window.

**Window → "Keep grabberX in the tray when the window closes"** (`closeToTray`, on by default). On: closing
hides the window, a one-time balloon says grabberX is still in the tray, and scheduled runs and app updates keep
working; Quit lives in the tray menu. Off: closing quits, after the usual "downloads are still running"
question when a run is active.

**Theme switch.** At the foot of the sidebar, above Settings: the moon in light, the sun
in dark, with the word **Dark mode** or **Light mode**, labelled "Switch to dark mode" / "Switch to light mode". The switch cross-fades the page in 200 ms.

**Updates menu.** The sidebar's **Updates** row, apart under History: the update arrows, the word, and at the right end the count of accounts with new
posts plus the runs that go or wait (a spinner while a check or a run goes; the accessible name reads "Updates: 3"). It is the one place that shows what runs. Its panel (glass in Liquid Glass,
with a ground of at least 86 % and words in `ink`) has `Check for updates` (or `Stop checking`) with the check's line and a
bar of accounts checked; **Running** with each run, its status and detail ("Videos 2/2 · 1,284 saved"), a bar for its progress (moving while the site gives no total) and
Stop, in plain ink because stopping loses nothing, with `Stop all` for several; **Waiting** in start order ("#1 in line") with Cancel and `Clear queue`; **New posts found** with how many files each has to
download, `Update` per account and `Update all n`; **Paused** with the `Paused` mark, what a check found for it and
`Resume`; a folded `Not checked` list; and a footer with `Open History` and `Update every
account`. An account's name opens its run in History. Esc, a click outside or going to another page closes it. It asks `/api/runs` every 2 s while something runs and every 5 s
otherwise, not at all in a hidden tab, and at once when this page starts a run.
**Not checked** groups the accounts by reason, each group with `Check again`, and `Check all n again` above them. Beside an account is what
helps for its reason: `Open the page`, `Download…`, `Update` or `Delete…`. What the last check found stays after a restart, and its line says how
old it is ("Checked 3 hours ago."). An account that got a download since is no longer in it.

**Windows notice and taskbar** (desktop app). While downloads that the user started run, the taskbar button shows how far they are. When the last of
them ends, one notice says what came of all ("3 downloads ended: 120 new files, 1 failed."), unless the window is in front or all were
stopped. A click opens History. Automatic updates keep their own notice, and downloads a phone started are told on the phone.

**Favorites and albums** (General): `Export…` saves favorites, albums and resume points as one file. `Import…` adds what
such a file or a daily copy holds and removes nothing; the row's hint then says what was added.

**About → Check for updates** (desktop only). Shows the updater's state under the row's name, always one line:
"Checking for updates…", "grabberX is up to date. Checked 2 minutes ago.", "Downloading grabberX 0.2.0 · 42%", or
"Couldn't check for updates: …" (cut short, in full in the tooltip). Once an update is downloaded the button becomes "Restart and update" (asks first while
downloads run). The tray menu has the same item.
In the About group a **gallery-dl** row links its **Source code**, since the installer ships it (GPL-2.0).

`Check cookies` probes x.com with the selected browser, since Settings has no account to check; the row is hidden when
the browser is **None**. A pressed check always answers, in a line kept under the row's name: "Not checked yet." ·
"Asking x.com…" · "Signed in. x.com accepts these cookies." · "Signed out of x.com." · "The cookies can't be read." ·
"Couldn't tell. Check that you're online and gallery-dl is found, then try again." A failed check says one of the same
two warnings as the Download page in that line. The Download page's own probe, which nobody asked
for, still speaks only when the cookies are bad.

**Phones.** One switch, **Share the gallery on my network**, with **Turn off automatically after**. Paired phones
are rows; a row opens that phone's page: its name, when it was paired and last seen, seven switches (all off by
default) and **Remove**. With every switch off a phone can only browse and save files.
**Can start downloads** lets it queue downloads onto the PC. **Can change
favorites** lets it add and remove favorites (§8.1). Four follow ADR-16: **Can manage runs and
history** (stop any run, clear the queue, delete runs, clear History), **Can delete and rename** (send files to the
Recycle Bin, rename or delete an account folder), **Can add folders and files** (New folder and Add files from the phone, which
delete nothing) and **Can change settings** (the phone's Settings page and pausing an
account). **Can view Google Drive away from the PC** hands the phone the Google sign-in and the encryption keys, so it
opens Drive's files by itself while the PC can't be reached (ADR-37). The group's ⓘ says what turning it off does and what to do
about a lost phone. **Pair a phone** opens a sheet with **Show code**: a QR code and the same link to
copy, good for five minutes and one phone. When the PC has more than one address, **Address the phone will use** chooses; a Tailscale address is taken first, as it
works at home and away.

**Google Drive (Experimental).** Off by default (`Sync selected accounts to Google Drive`); while off, no Drive code
runs and no network calls happen. Turning it on shows the sync status (below), **Google account** (OAuth Client ID,
optional Client secret, **Sign in with Google** via browser loopback, **Sign out**, and a collapsible
setup guide), **Encryption** (below), **Accounts to sync** (below) and a link to Storage, which has the limit and **Clear**
of opened Drive files. Only photos and videos are uploaded; `archive.sqlite3` is never
uploaded. The sync never deletes a file on the PC. A file or folder deleted in grabberX goes to Drive's trash too, two minutes later (time for Undo) and once no
phone that downloads has it any more (ADR-21); a file that is only missing from the PC stays on Drive. Drive-only files appear directly in the Library
and account gallery with a quiet cloud icon on their tile, stream thumbnails and seekable video through the local cache
on demand, and show a loading pill (`Loading from Google Drive…`) or plain error fallback in the viewer when offline or
signed out.
The phone's Settings has the same **Google Drive** group (switch, sync status, **Accounts to sync**,
uploads at once, and a way to Storage for the cache), changed only with "Can change settings". Signing in and out and everything about the
encryption key stay on the PC. Under it, **On this phone** says whether this phone can open Drive without the PC, or why
not and which switch on the PC turns it on; it shows while away too. A phone paired before HTTPS gets no
access whatever that switch says (ADR-18), so there it says so and has **Pair again** beside it (`core/drive-access.ts`).

**Sync status.** Laid out as the Download page shows a run (`driveSyncView` writes the words for the PC and the phone):

- What is going on, with **Pause** and **Sync now** beside it: `Syncing alice`, `Paused`, `Up to date`, or what is in the way.
- One line for the file on its way, `foo.jpg (+3 more)`. Of several at once the one that started first is named, so the line
  doesn't jump with every small file, and only a large one shows a percentage. With no upload it holds the explanation.
- The bar, then the totals (on Drive, waiting, Drive-only) and `198 of 1,524 files · 13%` for that account.

It is read again every few seconds, so every line keeps its place when it is empty and nothing below it moves. **Pause**
(`paused` in `drive.json`) stops uploads at once, also after a restart, until **Resume**. A large file continues from where it
was, and Drive-only files still open. It is told apart from `Paused while a download is running`, which ends by itself.

**Accounts to sync.** A row says `3 of 50 chosen` with **Choose…**, which opens a dialog: the accounts as covers, three
across, each with its name, its status (`42 on Drive · 12 Drive-only`, `Syncing…`, `Paused`, `Offline`, `Rate limited`,
`Sign-in expired`) and a checkbox; **Select all** and **Clear** above, **Cancel** and **Save** below, which stay in view
while the covers scroll. Ticking changes nothing by itself: uploading starts with **Save**, and **Cancel** forgets the
ticks. The phone has the same as a bottom sheet. Under the row, **Uploads at once** takes 1 to 32: a number on the PC, a slider on the phone (up to 8 with an older PC).

**Encryption.** One switch, **Encrypt uploads** (on by default), and one row, **Recovery key**. With no key the row
offers **Create key** and **Enter a key**, its line says `Needed before anything uploads. Used encryption on another PC? Enter that key.`, and the
status line says `Set up encryption to start uploading.` Nothing uploads, encrypted or not, until there is a key that was saved.
Creating one shows it at once, with **Copy**, **Save file** and **I saved it**; until that last one is pressed the row's
line is in the danger tone: `Not saved yet, so nothing uploads until you save it. Without it, your encrypted files can't be opened if this PC's data is lost.`
Afterwards **Show** and **Hide** reveal it again. **Enter a key** opens a field under the row for a key from another PC;
a mistyped one is refused under the field. When Drive holds files under a key this PC doesn't have, the status line says
so. The group's ⓘ: `Files are encrypted on this PC before upload, so Google can't see them or their names. Files
already on Drive stay as they are.`

Settings → Drive has **Keep on this PC**: a checklist of the accounts only on Drive, each kept whole on the PC, with a
line saying how many of their files are here.

### 8.1 Phone screens (the Android app)

The phone side is the native app in `apps/mobile/` (ADR-18); the PC serves no web pages to phones. It follows the desktop's
look at touch sizes (§2) with iOS conventions: large titles, accent text buttons, grouped rows, bottom sheets. That is Classic;
§8.2 and §8.3 say what Liquid Glass and Material 3 Expressive do in another way. Apple
Photos is the reference for the gallery's layout and gestures. A target is at least 48 dp to hit (`TOUCH`), Android's own number; what is drawn may stay 40 to 44.

- **Pairing.** **Scan QR code**, or paste the link, from grabberX → Settings → Phones → **Pair a phone**.
- **Settings** opens from the sliders button in the header of every tab's first screen, before the ⋯ menu. Its six sections are tabs at the bottom, in the place of the app's
  own (`settings/tabs.tsx`): one tap changes the section, with no slide, and each keeps its place and what is half typed in it. It opens on the section it was left on. It lies over the
  tabs, so leaving it shows the same screen again, at the same place. A phone that may only look at the PC's settings has them on one page, **PC settings**, from General, Downloads and Drive.
- **Pages inside Settings** all look the same: a small title in the bar, groups 16 dp from the edges. Large titles are for the five tabs.
- **The list view** has **Status** and **Website** above its rows: values with a menu in Liquid Glass, chips in Material, words in Classic. Its order is
  in the ⋯ menu, as the grid's is.
- **Held glass on a page that scrolls:** a swipe scrolls the page; a finger that rests on a button for 160 ms pulls the glass and the page stays.
- **Tabs.** A bar at the bottom: **Library**, **Favorites**, **Download**, **History** and **Search**, the current one in accent.
  Search opens the screen that finds accounts by name, as Liquid Glass's search circle does: a way back to the Library
  and the field at the bottom, above the keyboard, plain on the bar's ground (no glass) in Classic and Material.
  The viewer covers it; select mode replaces it.
- **Back.** Android Back closes the top layer first (menu, sheet, viewer details, viewer, select mode) and only then
  leaves the screen.
- **Library.** A **Grid** / **List** switch leads the header, remembered. Its sort is Last opened, Last updated, Most viewed
  (§6.1, scored on the phone), Name or Size, and in List also Files. **Grid** is 2, 4 or 6 albums across (pinch;
  remembered; two at first): a square cover of the newest post (never a story while there is a post), its name, and the file count with the site's tag (§6.1), which six across
  leaves to the screen reader; there the whole folder name is shown instead. **List** is for looking and opening: one
  account to a row, with its cover (48 dp), its name and one line under it: files and size, and the status only when it is not `Up to date`
  (`Queued`, `Running`, `Paused`, `Failed 2 days ago`, `Last run …`). ⋯ has Open, Update, Update settings…,
  Pause or Resume updates, Add files…, Set account…, Rename…, Delete folder and Download with options. **Select accounts** in the Library's ⋯ menu brings the check boxes in. Touching and holding a row, or an album's
  cover in the grid, opens the same menu with a haptic tick, as right-clicking does on the PC. Above the rows: the sort and the Status and Site filters, and select all while choosing. A paused album's cover in the grid carries the mark in the corner opposite `New` (a `warn` dot at six across). While a filter is
  on, the line under the title says what it lets through (`3 of 45 accounts: Failed, Instagram`). Choosing accounts puts
  a bar in the tab bar's place with the way out, `n selected` and `Update n`; Back clears the choice. Each look lays
  these out its own way: Liquid Glass has the sort and filters as icons in one flat capsule beside the title and a
  floating bar for the choice, Classic a row of blue icons with the chosen words and a toolbar, Material filter chips and
  its bottom app bar. A menu sorts the accounts, updates all of them, makes a **New folder…** and opens Duplicates; a button shows
  offline progress. An empty Library has **Download an account**, which opens Download with the keyboard up. **Open folder** is the PC's alone.
- **New and Updates.** Two buttons at the top of the Library, each with its count as a badge on the icon and never as a bare number. **New** opens the new posts (§6.3.5). **Updates** (`/updates`)
  has the last check with `Check` (the PC looks, or this phone where it does the updates, ADR-58; `Stop` while it runs) and everything the PC's Updates panel has.
  While a check or an update runs the accounts stand there: **Updating now** with each run's progress (a tap opens
  it in History), **New posts found** with `Open` and `Update` per account and `Update all`, **Paused** with the mark and
  `Resume`, a folded `Not checked` by reason with `Check again` ("Can start downloads" on the PC) and, for a check of this phone's own, `Sign in`, and `Update every account`.
  Away from the PC all of it works; `Resume` waits for the PC (ADR-60). While the phone checks, its notification says how far it is and has
  **Stop**. A PC too old to check for a phone says so in place of `Check`. A PC too old to say what each
  account's updates came to leaves the status line empty and offers no Status filter.
- **New folder and Add files** (§6.2.2). New folder is in the Library's ⋯ menu and on the empty Library, Add files… in every account's menu, Singles
  too. Both are a painted sheet over the whole app: **Folder name**, **Linked to an account** (off; on, the site and the account under it),
  **Photos and videos** with **Choose**, **Add more** and **Clear**, then **Cancel** and **Save**. **Choose** is Android's own file picker, as its
  photo picker hides a file's name and date. While files are copied the sheet stays where it is, with how many are done and **Stop**, and goes on
  with the app off the screen. A PC that stops answering is waited for up to ten minutes. The rows need the PC and "Can add folders and files", and say
  which is missing, or that the PC is too old. Nothing is kept for later.
- **Set account.** A sheet from the same menus, with the site and the account as in New folder. It needs the PC and "Can delete and rename". Where nothing says whose an album is, `Update`
  on its page opens it, its status is `Account not set`, and Updates offers it. A PC too old for it says so.
- **Update settings.** From an account's menu (a list row's ⋯, a held row or cover, or the account's own menu) or for the chosen ones: a screen with **What to get**, **How far back**
  (`All new`, `Newest`, `Since`, `Between`), the number of files or the dates (`YYYY-MM-DD`; in Material the file counts sit on their own line under **Files**, as
  its segments need the width), **Ask me after the first file**, the switch
  **Use this for later updates too** and one button that names what it does (`Update the newest 10 files`, or `Save` when there is nothing to update), as on the desktop. The PC narrows its update as the desktop's dialog
  does; away from the PC the phone narrows its own. The first-file question is the app's usual confirm (`Stop here`,
  `Keep going`), asked from any screen while the app is open. A PC too old for limits says so and nothing starts.
- **Account.** One flat stream, as on the desktop. Square tiles in month sections, 2, 3 or 5 across (pinch;
  remembered). Badges: file count for a stacked post, length for a video, a star for a favorite, and top left how
  the file is on this phone: a small phone when it is there for good (its own download or a kept file), a small clock when
  it is only cached because it was opened and goes when that room runs out (`onPhoneAs`). The header has
  **Update** (reads `Queued` or `Running` as on the PC), **Select**, always the word, and a **⋯** menu (**Pause**
  or **Resume automatic updates**, **Rename folder**, **Delete folder**, and
  **Split folder…** while the folder holds two sites, which the subtitle then names: a sheet with the PC's plan, each new folder's name
  open to change). Under the title, one row in every look: Show (All, Photos, Videos,
  Favorites), what can be done with all of it, and the order as one button that turns it round. In Liquid Glass Show is the PC's toolbar: icons on a track of glass under a sliding lens, with round buttons of glass beside it. In Classic and Material it is
  chips with words, which scroll sideways where they don't fit. An album with stories has **Posts**, **All** or **Stories** first in that row, as one button with a menu. It scrolls away with the title. Then one round
  button above the tab bar, on the right, opens the same choices as a menu. It is blue while Show is not All, and hidden while selecting. In Liquid Glass it is the same circle as Search (62 dp), right above it. **Singles** (§6.2.1) has a title for each website
  where others have one for each month, with the count at its end, in the Library and in Offline; in Liquid Glass the toolbar names the
  website as it names a month. A PC too old to send the websites leaves it by month. There is no "New since
  your last visit" section, and the phone never marks anything as seen.
- **Badges** (tiles and covers). Which marks fit, and where, is decided only by `core/badges.ts`, and words in one are drawn by
  `BadgeWord`. Two marks never touch: where a tile is too small, the smooth mark goes first, then the length, and never the star. On
  a cover, New and Paused are both words or both dots, and they stand inside the rounded corner.
- **Select mode.** The header has **Cancel**, "n selected" and **Select all**; the bottom bar has **Save**,
  **Keep here** (or **Stop keeping**), **Share** (one file at a time), **Favorite** and **Delete**, each an icon with its word under it, in every look. A chosen file has
  the PC's mark: a 3 dp accent ring inside its edge, a round tick bottom right, the picture at 0.94 and nothing laid over it. Delete asks first ("They go to the Recycle Bin on the PC, so you can restore them
  there."); files the PC could not move stay and are counted in a notice. The notice after a delete has **Undo** for
  8 s, which brings the files back from the PC's Recycle Bin (`files.restore`), in the viewer too. Press and hold works
  as in §6.5.
- **Viewer.** Swipe sideways for the previous or next file, up for details, down to close (with details open, down puts
  them away first). A tap hides or shows the controls. Over a photo they stay until that tap; a playing video hides them after 3 s, in full screen after 2. A zoomed photo glides on when let go and stops softly at its edge. Pinch or double-tap zooms a photo;
  double-tap on a video skips 5 s on the left or right third and plays or pauses in the middle. The header has Close and a **⋯** menu:
  Share, **Slideshow** (with more than one file), what keeps or finds the file and, for a video, **Loop**, smooth motion and **Autoplay** under **Video**. **Made on**, **Method** and **Frame rate** each open a list in the same menu, two steps from the player and never deeper; it slides in 12 dp, in 150 ms. The slideshow runs as on the PC
  (§6.4), dipping out and in over 500 ms; starting it hides the bars, a tap brings them back, and it waits while
  details or the menu are open. Details shows the caption, date and link from the post's metadata as on the PC, read
  from the PC (`GET /m/api/post`) when the sheet opens. A filmstrip that can be swiped to scrub sits above the bar **Download**, **Favorite**,
  **Details**, and **Delete** when the phone may delete. Full screen keeps the app's own player and turns the screen to
  landscape for a wide video.
- **Video player.** A scrubber over three clusters: speed and mute at the start, 5 s back, Play and 5 s on in the middle,
  smooth motion and full screen at the end. In full screen **More options** is there too and opens the viewer's one menu, which takes smooth motion's place where the
  video is upright. Buttons are 48 dp, as are the viewer's others (two to a side give up a little
  under 360 dp). The scrubber takes touches over a 48 dp band, shows what is loaded, and while dragged says the time in a
  bubble over the thumb. Its times hang under its ends, and stand beside it from 600 dp wide. The speed button opens
  the PC's panel over the bar: the speed now, a snapping slider for every speed (0.1× to 3×), and 0.5×, 1×, 1.5× and 2× to
  press. The slider leaves it open and one of the four closes it; in full screen the bar stays while it is open. A spinner comes over the picture once
  a wait has lasted half a second. A video that can't be played says so in the scrubber's place and keeps the buttons.
  In full screen the bar lies over the picture on a dark ground that fades out above it, and messages keep clear of it.
  The times follow the player by themselves; nothing else is redrawn as it plays.
- **Favorites.** The PC's list, in the album's grid: the same column count and pinch, Show (All, Photos, Videos) and Sort
  by row, press and hold, and select mode. Under the title, "128 posts from 14 accounts", or "31 of 128 posts" while
  something narrows it. With more than one account, **Find an account** narrows the sections to names that hold what is
  typed. The header has **Select** and a **⋯** menu, **Arrange by**: Account name, Most favorites, or Month, which puts all
  accounts together. These hold until the app is closed; only the column count is kept. A section's title opens the account,
  is pinned in Classic and Material and shown in the toolbar's pill in Liquid Glass, as months are; while selecting, **Select**
  at its end takes the whole section. The bottom bar has **Save to phone**, **Share** and **Unfavorite**, which answers
  "Removed 3 favorites." with **Undo**. There is no Delete here. Tiles carry no star, as every one has it, and the viewer's
  second line starts with the account. Empty: "No favorites yet. Press the star on a photo or video to keep it here.", and,
  while **Can change favorites** is off for this phone, where to turn it on. With the PC away the list stays browsable and
  can be changed; the PC is told when it answers (ADR-37).
- **Download.** **Run on** (PC or This phone) is at the top. The account field follows (52 dp), with its message inside its own box, on one line whose room is there from the first letter (an error may take two), then **Site**, Media,
  Posts, Stories and Highlights where the site has them, and Posted. One row, **More options**, opens a sheet with the rest of §5.5 and says how many are changed. **Preview files** and **Download** (`Queue` while the account has
  a run) stick above the tab bar side by side, on solid paper, in every look. **Clear** appears in the bar once something is typed. **Running now** (or **Recent runs**) follows the form, and **See
  all** opens History. The keyboard comes up by itself only from **Download an account**. **Run on** is This phone by itself while the PC can't be reached;
  on the phone the form leaves out parallel downloads, metadata and the browser for cookies, and a site it isn't signed in
  to opens that sign-in when **Download** is pressed. There is no terminal command: the phone never sees PC paths. Without **Can start downloads**, one
  notice takes the form's place and names the switch to turn on in PC Settings → Phones.
- **Who updates.** Settings → **Phone** starts with **Update accounts with**: Automatic, PC or This phone, with one line that says what the choice
  does. Automatic is the PC, and this phone while the PC is away. Every Update on the phone follows it, and says "On this phone, as chosen in
  Settings." where it runs here for that reason. The PC's automatic updates go on either way, as the group's foot says.
- **History.** The PC's runs, newest first, grouped by day, with **Retry failed**, **Stop all runs** and **Clear history** in
  the menu. Clearing takes the PC's runs and the phone's own. Without the PC, or without "Can manage runs and history", it takes only the phone's
  own and says so. One of those that the PC doesn't have in full yet is in the PC's History once it has arrived. A run shows its outcome, counters, the settings it used and its log, with **Run again**, **Open album** and
  **Delete from History**. The phone's own downloads are in the same list, marked "On this phone", until the PC has them.
- **What Settings holds.** **General**: Look, Group a post's files, **Pinch to zoom** (Live or Fade), **Album transition** (Zoom: an album opens out of its cover; Slide: it comes in from the side), **Haptics** with its **Haptic strength** (Soft, Light, Medium or Firm), the PC's sign-in cookies, and in Liquid Glass the **Glass** group
  (its sliders folded under **Fine-tune**, its switches under **Touch and motion**). **Downloads**: default media, runs
  at the same time, history retention, Remove empty accounts, automatic updates, stories in updates. **Motion**: Smooth motion, **Made on** and **Quality**, with everything else behind one row, **Advanced**, then **Processed
  videos**: the copies the PC keeps (three at most, then **View all N videos**, a screen of its own). A saved one plays
  full screen; **Stop**, **Remove** and **Delete** need **Can change settings**. The group is left out
  when the PC has none to tell of or runs an older version. **Phone**: the sites
  this phone is signed in to, **Downloads on this phone** (sync, **Free up**, **Show in the phone's gallery**, gallery-dl), **Automatic updates while your PC is away** (off, on Wi-Fi, on any network; ADR-62), **Notifications**, **App lock** and **Home screen widget** (below), **By account** (§6.3.3), what this
  phone may do, and the connection with **Unpair**, which warns when favorites still wait to be sent. **Storage** (§8.4): sizes, limits and **Clear**, and what to save (ADR-40). **Each account** is a screen of its own: tapping an account opens a sheet with
  what this phone keeps of it (`Keep here`: no, every file, or the newest 50, 200 or 1,000; `Which files`), with a quality
  for photos and for videos. **Keep on this phone** is in the viewer's menu (checked while kept; tapping it then lets the file go), and as
  **Keep here** in the bar under a selection (**Stop keeping** when nothing in it is left to keep and some of it is kept by hand).
  A file that is here already as a favorite, or with its whole album in full quality, isn't kept a second time: the row and
  the button are off and say why, and a selection keeps only the rest (`keptBy`). Taking the star off then lets it go. **Keep album on this phone…** is in an
  album's menu, the menu of a held cover and **By account**; a kept album has **Change kept quality…** and
  **Stop keeping album** there. Each opens one sheet: `Photo quality` and `Video quality`, only for the kinds there are
  (Original, Very high, Balanced, Compact), each with its size, the room free on the phone, and **Keep**. It starts
  from what was picked last. **Drive**: Google Drive, and whether this phone can open it without the PC. The PC's settings are saved as they change, except the accounts to sync, which wait for **Save**; without
  **Can change settings** none of them are among the phone's own: one row at the end of the list, **PC settings, view only**, opens them on a page of their own. With it they stand under **On the PC**. The gallery-dl path, the media folder, closing to the
  tray, pairing and the permission switches stay on the PC.
- **Notifications.** **Tell me about downloads** (off, or what kind) and **Tell me about new posts**, which comes after a check on the PC and has **Update
  all** in the notification. With the PC away the phone looks itself, and its notification has no button (ADR-62). The phone asks the PC about every 15 minutes, and about every minute while a download runs. When Android doesn't allow
  notifications, a line says so with **Open settings**.
- **App lock.** **Lock grabberX** asks for the fingerprint, face or screen lock when the app opens, and **Lock again** says how long it may be away
  first. Turning it on or off asks too. The cover has the paper color, "grabberX is locked" and **Unlock**, and hides what is under it from the screen
  reader and from Android's recent apps.
- **Home screen widget.** **Shows** a random photo or the latest downloads, **From** every account or one; **Add** places it. Pictures saved on the phone
  show anywhere, the rest while the PC or Google Drive can be reached.
- **Checkbox.** The PC's, with a clear grey edge on white while empty (a glass cap that swells while pressed, a check that draws itself) in Classic and Liquid Glass; on the
  phone the cap is drawn, not refracted. Material has its own (§8.3).
- **Disabled actions.** An action whose switch is off is shown disabled with one line naming the switch to turn on in
  Settings → Phones on the PC; it is never hidden.
- **When the PC stops answering (detached mode).** The phone gives it 3 s, then runs detached: a quiet **PC away**
  label stands in each screen's header (tap it to try again; **Retrying…** shows only for such a tap). It takes no room
  of its own, so nothing moves when it comes or goes. A notice says `Your PC can't be
  reached` with **Try again** for 3 s, then leaves on its own. The notice comes back only when the PC is lost
  again after it answered; nothing stays on screen that has to be closed.
- **When the phone has no connection.** The label says **Offline** and there is no notice. The Library shows what is on this phone by itself, behind a small
  **Offline** tag beside its title (once nothing covers the tabs), and all of it again when the connection returns; a tap on the tag does either at any time. The tabs stay as they are: **Download** is dimmed
  and has one line inside. A link shared from another app opens Download all the same, and the download waits for the connection. The tag lists only what opens without a connection:
  files the phone downloaded or keeps, and videos with a cached smoothed copy. Nothing tries Google Drive.
  With nothing there: "Nothing kept on this phone yet" and **Choose what to keep**, which opens Kept files.
- **While detached.** The library it already holds stays browsable, the viewer shows the saved copy and says so, and actions that need the PC
  are disabled. **Update** and **Download** still work: the phone does them itself (ADR-36). Files only it has are in their
  albums like any other. Deleting one says it is for good, as the phone has no Recycle Bin.
  What the PC said last stays, also after a restart: History, each account's status, and which are paused (`core/kept-answers.ts`).
  A run it was on then is shown standing still, with `When your PC last answered`, and keeps no account busy (`runsGoingOn`).
  What can't be done for want of the PC says so, and never names a permission instead.
  **Settings** shows the PC's own as it told them last, with a line that says so. What the phone may do, **Captions of older posts** and
  Storage's **PC** side are left out until the PC answers.
- **Waiting changes (ADR-60).** Pausing automatic updates, setting an account and changing the PC's settings work away from the PC. The phone shows
  the change at once and says `Your PC is told when it's back.` **Waiting changes** (Settings → Phone, and the Library's menu while there are any) lists
  them with **Cancel**.   Renaming, splitting and deleting wait in the same way, with **Undo** in the message. A delete says that the files go to the Recycle Bin on the PC as soon as it's back.
  **New folder…** and **Add files…** keep a copy of the files on the phone, show them in the library at once and list them there with **Cancel** (ADR-61).
  Where the PC's own state changed meanwhile nothing is done until the person has chosen: the Library says
  `Your PC asks about 1 change`, and the list offers **Use mine** (**Delete anyway** for a delete) and **Keep the PC's**. What the PC can't do stays there with its reason, **Try again** and **Drop**.
- **Share to grabberX.** grabberX is in Android's share sheet for text. The link is read by `packages/shared/src/lib/shared-link.ts`
  and fills a fresh Download form; nothing starts until **Download** is pressed. A post shows **Only this post** (on),
  and off means the whole account; a post whose link names no account has no switch and saves into `<site>_posts/`. A
  profile fills the account. Any other link runs as Other URL. An open viewer closes. A single post of a site other than
  X runs as that link ("Other URL") into its account's folder; such a run is never what **Update** repeats
  (`isPostLinkRun`). Windows has no share target without an MSIX package, so the desktop has none.
- **Smooth motion.** The viewer's **⋯** menu has **Smooth motion** and **Method** (picking a method turns smooth
  motion on), and **Frame rate** with the same choices as Settings. Settings → Motion → **Advanced** has the PC's open-svpflow choices (including
  **Match playback speed** and **Frame rate**, with **VSync (screen rate)** for as many frames as the phone's screen shows, nothing cached), each option group folded under **All
  settings**. With speed matching on, **Slow motion limit** under it sets the most frames made for each second of video:
  240, 360, 480 (as it comes) or 600. It holds for both **Made on** choices. **Extra parameters** are rows that show the start of their JSON (or "Not set"); a tap edits it in a
  bottom sheet with a several-line field that says what's wrong before Save. **Start over** resets them all after asking.
  The phone keeps its own settings and has no NVIDIA Optical Flow. **Half-size motion search** is on unless switched off.
  With LSFG as the engine, **LSFG version** (3.1 or 4) comes first, then whether its shaders are here, or what to do to get them, then **Lossless.dll** (**Choose**, then **Remove**) to do without the PC; **Performance mode** is
  there with 3.1 only. The viewer's **Method** lists LSFG 3.1, LSFG 4 and RIFE after open-svpflow's methods.
  With RIFE there is only **Motion detail**. A build without RIFE's library, as for an emulator, doesn't offer it.
  A video the phone can't keep up with, or one that plays while the phone gets hot, is drawn with lighter settings than the ones chosen, then with fewer new frames,
  then as it is. Only that last step is said: a note in the viewer, with the bars, that can be closed (`smoothTroubleLine`). The settings chosen come back step by step once there is room for them. The first second after a seek is not judged. A video played as it is gets another try after 10 seconds, then after
  twice as long each time up to 5 minutes, and at once after a seek.
  **Made on** chooses **This phone** or **Your PC**. With the PC, Settings shows **Algorithm** (Block search, NVIDIA
  Optical Flow, LSFG 3.1, LSFG 4, RIFE), **Frame rate** and **Match playback speed** with its limit, and the
  viewer's menu has **Algorithm** in place of **Method**. The video starts from the PC's saved copy when there is one. Block search and
  NVIDIA Optical Flow otherwise play while the PC makes them, and a seek waits a few seconds.
  Anything that stops the PC doing it is said the same way, and the original plays.
  While the PC's saved copy plays, the viewer's **Download** asks which file, **Smoothed video** or **Original video**,
  as on the PC, and the menu has two rows under **Smoothed video**. **Cache on phone** keeps it inside the app to play
  without the PC; it reads `Caching 40%` on the way (tap to stop) and then **Cached** (tap to remove it). **Save to
  Photos** puts a file in the phone's photos for other apps, as `<name>_smooth.mp4`. Settings → Motion's processed videos
  have the same two under each video, and there the file keeps the PC's own name (`<name>_<what made it>.mp4`). They play
  in the app's own player, with the viewer's controls, skips, pinch zoom and full screen. With the PC away the list shows the cached
  ones, and the viewer plays a cached one where smooth motion on the PC is on, or where the phone has nothing else of the
  video. What the PC is making as it plays has no file yet, so it has nothing to keep, as on the PC. Settings → Motion → **Smoothed video cache** → **Cache PC-smoothed videos** (on by default) keeps each of the PC's saved copies whole once it has
  played for a few seconds, from the pieces already fetched to play it, under a limit of its own (2 GB unless changed),
  where the one played longest ago goes first. Such a copy plays without the PC like a cached one, and its menu row still
  reads **Cache on phone**: caching it on purpose moves it out of that limit for good. One cached on purpose always plays
  over a played one of the same video, and is never removed by the played ones' limit or their Clear. **Download over**
  chooses **Wi-Fi and mobile data** (the default) or **Wi-Fi only**. Turning the switch off, or choosing Wi-Fi only while
  on mobile data, stops the one on its way. A video whose cached copy was removed by hand isn't kept again because it
  played, until it is cached on purpose again.
- **Videos smoothed on the phone.** Settings → Motion → **Smoothed video cache** splits caching into **Cache videos smoothed on this phone** (on by default: hardware-encodes smoothed frames directly as they play without a second GPU smoothing pass) and **Finish incomplete copies in background** (**Off**, **Only while charging** by default, or **Always**). When a video isn't captured cleanly from start to end during playback, it is smoothed in the background into a file (Media3 Transformer, at 1×, every frame waited for, nothing stepped down) and kept with the played smooth
  videos, under their limit and Clear; its row reads `<method>, on this phone`. One is made at a time, from the nearest
  whole copy of the original (the phone's own download, a file kept whole, Drive while the PC is away, then the PC),
  only while no video is open to be smoothed for the screen, playing or paused (a player about to smooth stops it and
  plays the video as it is until it has, and it is tried again), and stops when the phone is unplugged (Only while
  charging) or runs severely hot. An original read over the network follows **Download over**. HDR videos and videos the
  settings add no frames to aren't saved. **Waiting to be saved** says quietly how many wait and for what. It works
  while grabberX runs, so a video waiting for the charger is saved once the phone is plugged in with the app open or in
  the background. One whose copy was removed by hand isn't saved again by itself.
- **One smoothed copy per video.** Settings → Motion → **Which copy wins**: **Prefer PC copy** (the default), **Prefer
  phone copy** or **Newest**. Of copies kept by themselves (played or saved here), the winner stays and the other is
  removed or not made: with Prefer PC the phone makes none of a video whose PC copy is here, and a PC copy kept later
  replaces the phone's; Prefer phone is the reverse; Newest keeps whichever was made last. While the winning side can
  smooth a video now (the PC can be reached and Made on is the PC, or Made on is the phone), the losing side's copy is
  passed over so the winner's comes to replace it. A copy cached on purpose always wins over one kept by itself, is
  never removed by these rules, and stops the other side's from being made.
- **Battery Saver.** Settings → Storage → When to save → **Pause in Battery Saver**, on by default. While Battery Saver
  is on, the phone collects no copies or thumbnails.
- **Touch.** What is felt has a meaning (`state/haptics.ts`): a **tick** for a choice, a step or a threshold, **done** when something ended well, **stop** before a delete and
  when something failed. Once for each act, never while dragging. One switch turns it off. **Haptic strength** is how a tick feels (Light at first); done is a step stronger and stop two, up to Firm.
- **Pressing.** Buttons of words shrink to 0.97 and fade to 0.6, 100 ms in and 160 out. A row gets `ink` at 6 percent as its ground at once, which leaves in 160 ms; its words never dim.
- **Notices** with Undo rise 12 dp in 200 ms and go the same way in 140. A second one changes the words and moves nothing.
- **Sheets** follow the finger from where they are, by the handle or the header. They close when the distance plus 0.15 s of the finger's speed is past 40 percent of their height, never on a flick up,
  and go on with the finger's speed.

### 8.2 The Android app's looks

The native app (`apps/mobile/`) has a **Look** choice under Settings → General: **Classic**, which follows §8.1,
**Liquid Glass**, which follows Apple's guidance ([Materials](https://developer.apple.com/design/human-interface-guidelines/materials),
[Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)), and
**Material 3 Expressive**, Android's own (§8.3). The first two are the phone's version of the desktop choice in §2.1. The choice
is three segmented buttons the width of the screen, under the row's name.

In Classic and Liquid Glass the app moves as the desktop does, with the same springs and durations (`packages/shared/src/lib/motion-core.ts`):
buttons shrink under the finger, an album opens out of its cover and goes back into it, a file out of its tile, sheets follow the drag.
Icons are the same drawings (`packages/shared/src/lib/icon-paths.ts`).

- **Material.** Glass is only for controls and navigation that float over content, never for content (groups, rows,
  tiles). It blurs and bends what is behind it (ADR-19), and is of the type the user chose: **Hybrid**, the default, or **Liquid**. A piece of glass is the
  same as the PC's piece of that type (§2.1). Over photos and video it is the clear variant. Sheets and dialogs are solid, with painted controls in them;
  with Hybrid they have the edge and the shadow of the PC's dialogs. Menus and notices hold words. In Hybrid they are the PC's menu glass, more solid and more
  frosted than a button's. In Liquid they are plain frosted panels: they blur and tint, and never bend or shine, whatever the Glass settings say, and the
  transparency setting can make them more solid, never clearer.
- **Tab bar.** A floating capsule, with **Search** as its own circle beside it. The current tab has a shade (Hybrid) or a pill (Liquid) beneath it, and every word is in the
  text color, as on the PC: blue words on clear glass had 1.6 to 1. On its way to another tab the pill is a lens of glass. Scrolling down 48 pt shrinks the capsule to that tab and the pill fades out;
  scrolling up 32 pt, tapping it, changing screens or reaching the top brings it back. A list that hardly scrolls and
  a bounce off the bottom leave it alone. It settles without a bounce. Search finds accounts by name, with the field
  at the bottom above the keyboard.
- **Toolbar.** No header bar. Back and Cancel float in a circle, each action in words in a capsule, and the icons
  together in one, as a PC toolbar's groups do. A switch in the toolbar, such as Grid and List, is glass too. A page's name in the middle is on glass too. Content scrolls under them and
  under the tab bar and stays sharp there: nothing is blurred or faded at the top or the bottom of a page, except under the buttons of Download. Only the status bar has a short fade of paper behind it, once
  the page has scrolled 4 dp, for the clock. With high contrast text solid paper covers the page behind both bars. A screen's list therefore fills the screen and starts with
  `useTopSpace()` of padding inside it, never below the header.
- **Months.** An account's month titles scroll with the grid and have no background; none is pinned. Once a title
  has passed the toolbar, a pill between its buttons names the month in view, and fades out again at the top. Classic
  pins the title at the top instead.
- **Menus and questions.** A menu swells out of the control that was pressed, as the PC's select does and in its numbers
  (`apps/mobile/src/core/menu-motion.ts`): its glass comes out from behind the control, holds on by a neck that thins and lets go, and comes to rest 12 dp away. Then
  its rows rise into place one after another. Closing is the same motion backwards, 2.4 times as fast, with the rows gone first; the control then gives a small nod. **Quick** plays both
  sooner. The control stays in its place and keeps its own glass. A painted control has no neck, as paint can't hold on to glass.
  Its look is the PC's glass menu: 15/20 medium words, 12/16 medium headings, 16 dp icons, 24 dp corners around rows with 16, 14 dp inside a row, a line between
  groups, a check in the text color, and the text color at 10 % under the finger. Rows are 44 dp where the PC's are 40.
  Menu items have icons (Lucide); lists of values have only the check mark, where the PC marks one with a dot. Menus
  over a photo or video are dark.
- **Where glass goes.** Only on what floats (toolbars, the tab bar, menus, the bar for a choice), on controls over photos and video, and on a screen's own tools at the head
  of its grid or list (filter, order, stories, the Status and Site pickers). Those scroll with the page, so they can't look through it: they show the paper's color (`GlassOnPage`).
  What lies on a page and scrolls with it, or is in a sheet or a dialog, is a painted capsule: a button in `button` without an edge (`useCapsuleFill`; with high contrast text it
  gets one), a field in `field` with a hairline edge (`useFieldFill`). `glass-place.test.mjs` lists the files that may draw glass.
- **Buttons** on a page or in a sheet are painted capsules that stretch and lean under the finger as glass does, in their own flat color (`FlatMotion`), with 15/20 semibold words: the main one and the red one in their
  color, a quiet one in `button` without an edge and words in the text color. No control is a bare blue word; that is Classic's. Toolbar icons are 20 dp on 44 dp of glass, and an icon alone
  is always an exact circle.
- **Values.** A setting's value sits in a 36 dp painted capsule with up and down arrows and grows into its menu of glass, a long text in
  one with a chevron, and a field is a 44 dp painted capsule.
- **Switches, sliders and segmented controls** have the kit's own grey and blue (#3291ff). Their knob, thumb and chosen
  pill are one flat color at rest, with no rim, halo or shadow, and turn to glass only while held or moving, showing the
  track under them. So they may lie on a page. Segmented controls are 44 dp capsules with 14 semibold words.
- **Questions** are the PC's alert: 320 dp wide, Cancel first and soft, the action solid, in red as it removes something.
- **Holding a menu.** A dragged finger moves and stretches the menu a little, and it wobbles back when let go.
  Holding a menu button opens its menu under the finger, with a haptic tick; dragging to a row and letting
  go chooses it. A tap on the button or a row works as usual, and a menu too long for the screen scrolls instead.
- **Sheets** have a 38 pt radius and float 8 pt inside the screen. Dragging the handle down closes them.
- **Shapes.** Capsule buttons, 56 pt rows, 26 pt group corners, controls concentric with what holds them, section
  headers in title case.
- **In the page.** But for the tools at the head of a grid or list, nothing that scrolls with the page is glass. **Find an account** is a filled field.
- **Viewer and selection.** Controls float over the media. A chosen tile has the mark of every look (§8.1); the actions have their words, with Delete apart. On a phone the controls lie over the file itself, so all of them, the title and
  the notes are clear glass that shows it. A file's details are a solid dark panel in every look, as on
  the PC. It rises from the edge of the screen and under the toolbar, and the photo moves with it on the same spring, both ways.
- **Video player.** The scrubber, with its times, each cluster and the list of speeds is a capsule of clear glass of its own, over the playing video, with no bar
  behind them. The PC draws none there, because its controls lie under the video and not over it. The player of a processed video (Settings → Motion) is the same.
- **Light that follows the tilt.** On the PC the light on the rim turns towards the pointer. A phone has none, so there it stays where it is in the room: lean the
  phone and the higher side lights up, on the rim and as a soft sheen on the face. A phone that is held still, however it is held, shows the glass exactly as the
  PC does. A finger on a button goes first. How much sheen a face has depends on what is on it:

  | Glass | Sheen | Why |
  | --- | --- | --- |
  | Tab bars, toolbars, round buttons, controls over photos and video | Whole | Small or floating, with little to read |
  | Menus, notices, dialogs | A third | It must stay faint behind words |
  | The search field | None, only its rim | What is typed stays clean |
  | The knobs of switches and sliders | None | They move under the finger, whose light goes first, and are too small to gain from it |
  | Sheets, rows, tiles, and every control on a page or in a sheet | None | They are not glass |

- **Accessibility.** High contrast text on the phone makes surfaces solid; Remove animations stops the movement and the light that follows the tilt.
  Nothing moves except from a touch or scroll (§4.2), and that light.
- **Glass settings.** Under the Look choice, a **Glass** group with the PC's settings (§2.1): a preview over colour, **Glass type**,
  **Style** (Standard, Clear, Soft), **Tint**, and under **Fine-tune** sliders for transparency, edge bending, color fringe, magnify,
  color strength, shine and shadow; Hybrid and Frosted also have **Frost** and **Edge width**, Liquid **Blur** and **Bend shape** (Rim, Bezel, Radial). Under **Touch and motion**:
  **Motion speed** (Standard, Quick: how fast menus open and close), **Light follows touch**, **Light follows tilt** (also off in Battery Saver), **Buttons stretch when pressed**, **Buttons that touch melt together** and
  **Shrink the tab bar on scroll**. **Selected tab color** is the phone's own, and **Reset** keeps the type. A change shows at once.
  Glass over photos and video stays dark whatever the tint. Kept on the phone. Settings saved before the type existed become Hybrid in the same style.

### 8.3 Material 3 Expressive

The third look follows Google's Material 3 Expressive ([m3.material.io](https://m3.material.io)), so the app sits with the
phone's own apps. It took the place of plain Material 3, and a phone that had that has this now. The look's picker calls it
**Expressive**. It has no settings of its own. Code: `apps/mobile/src/ui/material.tsx` for its controls, `material`
branches in the shared ones (`useLook().material`), `src/core/expressive.ts` for its sizes, shapes and springs (from the tokens of
Compose Material 3), `src/core/material-color.ts` and `src/core/material-type.ts`.

- **Colour.** On Android 12 and later the colours come from the wallpaper (dynamic colour): the system's accent and
  neutral palettes are read from the `system` module and turned into Material's colour roles, with any missing tone
  made by changing lightness only. Android 14 and later also give the roles themselves, which are used where they
  exist (the surface containers' tones aren't among the palettes' shades). They are read again whenever the app comes back to the front. Older phones get a
  scheme made from grabberX's blue (#0071e3), the tonal spot scheme of `material-color-utilities`. The page is the
  surface, groups and fields the container colours, the accent is primary, lines are outline variant. Light and dark
  follow the phone; over photos and video the dark scheme is used.
- **Type.** Roboto (the system font), on Material's type scale: each size the app uses maps to a role (headline,
  title, body, label) with its line height, weight and letter spacing. Text set in a role keeps it: a menu's hint and a field's label are
  body small (12/16). Titles take the emphasized roles: a screen's is headline large (32/40) in medium weight, and the current tab's word is bold.
- **Shape answers.** A control's corners say what happens to it (`Morph` in `material.tsx`). A button is fully round and gets 8 dp corners
  under the finger (12 dp for the large one). What is chosen has a shape of its own and not only a colour: a chosen piece of a button group and a
  chosen chip are fully round, a chosen row of a menu, sheet or list has larger corners. Android's ripple (10 % of the content's colour) stays.
- **Groups.** 24 dp groups whose rows are separate pieces 2 dp apart with 4 dp inner corners (as in Android's Settings), which grow to 16 dp under
  the finger. History's runs and the Library's list are drawn the same way. 16 dp covers, 28 dp sheets and dialogs.
- **Bars.** A top app bar (64 dp) with an arrow back and round buttons on discs. A screen's large title is under it, and comes up into the bar once it
  has scrolled away (`ui/bar-title.tsx`); so the Library's **Grid** and **List** stand beside its title and not in the bar. A navigation bar (64 dp) on the
  container colour, whose pill indicator springs out from the middle of the current tab, with **Search** as its last destination. Choosing items puts a **floating toolbar** in its place: a round container (64 dp) 16 dp from the edges, with what it has
  to say on a pill above it. Its actions keep their words, as Keep and Share are not told by an icon alone. The viewer's tools lie on the same toolbar, dark.
- **Update is a split button** (`ui/split-button.tsx`): the update itself, and an arrow with the other ways. On an account's page it stands under the title, not in the
  bar, with **Update settings…** and **Pause automatic updates** in its menu. In the list's selection bar the menu holds **Update settings…**.
- **Filters.** Show over a grid is a row of filter chips (the chosen one filled, with a check), which scrolls sideways where
  it doesn't fit, and the sort an icon button at its end.
- **Pickers.** A setting's value is a tonal button with a menu's arrow.
- **Controls.** Material's switch (with a check on the handle when on), connected button groups in place of segmented buttons (the chosen one in primary), checkbox,
  filled, tonal and text buttons, and outlined text fields. What a screen is for (Download, Scan QR code) is a large button, 56 dp. Search fields are 56 dp and fully round.
- **Waiting and progress.** Where nobody can say how long, a shape that turns and changes into the next (`Loading`), on a disc where a page waits.
  Where it is known, a line that is a wave as far as it has come (`ProgressRail`). Both are drawn by Android (`ExpressiveViews.kt`), as the app is busy just then.
  Pull to refresh keeps Android's own spinner.
- **Video player.** From the dark scheme: Play is wide and the one filled button (primary), round while the video stands still and squarer while it plays. A toggle
  that is on lies on the primary container. The scrubber is Material's slider with a 16 dp track (24 dp elsewhere), a gap either side of an upright handle, what is loaded in the rest of the
  track, and a dot at the end. The viewer's header has the arrow back and its title at the start.
- **Menus** lie below the control that opened them (above, where only that side has room) and spring out of the corner by it. Each group is a piece of its own, 2 dp
  apart, with icons at the start. The chosen row has a check and the tertiary container's colour.
- **Sheets and questions.** Sheets rise from the bottom edge with a small handle and a 32 % scrim. Questions and
  renames are dialogs in the middle, with text buttons at the end; a step that can't be undone is in the error colour.
  Messages and connection problems are a snackbar.
- **Motion.** Springs with Expressive's stiffness and damping. What moves or changes shape goes a little past its end and comes back; colours and opacity never do, nor a
  sheet, as the page would show under it. What leaves takes 150 ms. Remove animations stops all of it, the loading shape and the wave too.
- **Left out** on purpose: a floating action button, which would lie on the pictures.

### 8.4 Storage (both apps)

One place for what grabberX stores, what it may take, and clearing it. Other tabs link here and keep no second limit or
**Clear**. Code: `packages/shared/src/lib/storage.ts` holds the sizes, the words and the sums for both apps.

- **Overview.** The total, the free space, one bar, and the parts that hold something in colours of their own: on the PC a dot beside the row's name, on the phone a list with sizes. The library is never counted, and on the phone neither are files it downloaded itself: a line says so. Sizes are
  read in the background once the tab is in front, into places that are there from the start, so nothing jumps.
- **Rows.** Each kind of data by itself: its name, `1.2 GB of 5 GB`, its limit where it has one, and **Clear**. There is no
  button that clears several.
- **The size control**, the same on both and in every look. The row opens a dialog (the PC) or a sheet (the phone): the size
  in large figures, `1.2 GB used · 80 GB free`, a slider that stops at ready-made sizes, the same sizes to press, and a field
  for a size in GB. A lower limit says first `About 600 MB will be removed.` and what goes first; the line has its room from
  the start. Nothing is saved until **Set to 5 GB**. The saved size is always among the choices as it is. Where no limit is
  possible there is **No limit**.
- **Clear** always asks. The question says how much it frees and whether the data comes back.

**On the PC** (Settings → Storage): **On this PC** lists Smaller copies for phones, Opened Drive files, Drive accounts kept on this
PC, Picture comparisons (**More like this**), Thumbnails, Processed videos, Thumbnails for phones, and Search, history and app data. Accounts kept from
Drive link to the tab that looks after them, and the app's own data has no button.

**On the phone**, a switch at the top chooses **This phone** or **PC**:

- **What to save:** two pages, the common choices first and the rest under **More options**. **Kept files** (favorites, by
  account, what is opened, by hand; under **More options**, **Files saved at once**, a slider from 1 to 128) and **When to
  save** (in the background, Wi-Fi, charging, Battery Saver).
- **In the background** (ADR-41): with **Save in the background** on, what is being saved goes on after the app leaves the
  screen, behind a silent notification that says how far it is (`1,200 of 8,000 thumbnails`) and has **Stop**. It ends by
  itself when nothing is left. **Stop** holds until the app is opened again.
- **Thumbnails** (ADR-40): **On this phone** says how many there are and what they take, with **Clear** (which also stops
  saving them), and on a second line what is going on. **Save all thumbnails** has **Save**, which starts at once whatever
  When to save says and becomes **Stop**. **Keep thumbnails up to date** saves those of new files by itself; the first
  **Save** turns it on, and **Stop** turns it off, with a message that says so. The two lines are always there, so
  progress moves nothing.
- **Saved here:** **Kept files**: those kept on purpose (by hand, favorites, accounts),
  not opened files. Clearing kept files offers **Clear, then save again** and **Clear and stop keeping**; neither touches
  opened files.
- **Cached:** Smooth videos, **Played smooth videos** (the PC's saved copies kept whole because they were played, and the
  videos smoothed on the phone and saved, with their own limit and **Clear**; clearing Smooth videos leaves them, and theirs leaves videos cached on purpose), Played videos,
  **Opened files** (files kept because they were opened, with their limit; they
  stay in the app's own folder, so Android doesn't wipe them, and **Clear** takes only them, never a file also kept on
  purpose), Opened Drive files and Drive thumbnails, each with a limit, and Pictures looked at, whose 250 MB can't be
  changed.
- **App data:** five rows, never one button. **Library list** is read again from the PC at once, so it can't be cleared while
  the PC is out of reach. **App settings** (**Reset**) covers the look, sorting, playback, smooth motion and when to save, not
  what is kept or any limit. **Google Drive access** (**Remove**, then **Get again**), **gallery-dl on this phone**
  (**Remove**) and **LSFG from Lossless.dll** (**Remove**).
- **PC:** the PC's rows, changed only with "Can change settings". A PC from before this shows what it can, and a line asks to
  update it.

How an action went is a message that leaves by itself. A size that can't be read says so where it would be, with **Try again**.

---

## 9. Copy voice

`docs/DESIGN-RULES.md` applies to every screen and every string, and wins where this file disagrees with it.

Short, plain, second person, no exclamation marks. Verbs on buttons: **Download**, **Preview files**,
**Stop**, **Update**, **Run again**, **Open folder**. Don't say "scrape", "job", or "extractor"
in the UI. Say **run**, **account**, **files**.
