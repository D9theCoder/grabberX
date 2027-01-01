grabberX is a quiet, local front end for `gallery-dl`, on a PC and on a paired Android phone. It looks like a good Mac or iOS app without the glass: solid surfaces, grouped rows, one blue accent, and the pictures doing the talking.

**This system is Classic, the default look.** The user can also choose Liquid Glass or shadcn on the PC, and Liquid Glass or Material 3 Expressive on the phone. Those looks have their own shapes and materials; `docs/DESIGN.md` §2.1, §8.2 and §8.3 describe them. Every shared control works in all of them, and what a screen does is the same in each. Where this system and `docs/DESIGN.md` say something about behaviour, `docs/DESIGN.md` is right.

## Principles

- **One accent.** Blue (`link` and `primary`) marks the filled action, links, switches that are on and what is selected. Red marks failures and removal. Nothing else gets color.
- **Solid surfaces.** No translucency, backdrop blur or gradients on controls.
- **Groups, not forms.** Settings and choices are rows in a rounded `sunken` box, divided by hairlines: label left, control right.
- **Words carry status.** "18 saved", "Nothing new", "Failed after 3 saved". Never color alone.
- **The pictures are the interface.** Accounts are square albums; a run shows what it saved as it lands.
- **Two themes, one system.** Every color has a light and a dark value. Components never name a theme.

## Color

- Page `paper`; sidebar `side`; group boxes, logs and commands `sunken`; menus, dialogs and fields `surface`.
- Text `ink`; hints and values `ink-2`; `ink-3` only for disabled text.
- `primary` fill with `on-primary` text for the one main action of a view. Other buttons are a grey `fill`.
- `danger` for failures and removal, always next to a word. `warn` for rate-limit waits, as text and icon.
- A finished run needs no green: it says what it saved.

## Type

- The system font on Apple devices, **Inter** elsewhere (`next/font` in the app). Monospace is the system's, and only for commands, logs and paths.
- 13px body on desktop, 15px on the main buttons of a page, 28px page titles, tighter tracking as size grows. Phones read at 16px with 32px titles.
- Sentence case everywhere. No uppercase eyebrows.
- Counters use tabular numerals so digits don't jitter.

## Space, size and shape

- 4px base. Groups are 16px apart; content columns are narrow (about 600px) and centered where a page is one task.
- Controls are 30px on desktop (28px small, 40px for the main action of a page), 40px on phones and never less than 44px to hit.
- Corners: 6, 8 and 12px (8, 10 and 14 on phones). Covers and groups use the largest.
- Shadows: `shadow-lift` on thumbs and knobs, `shadow-float` on menus, dialogs and sheets.

## Layout

- **Desktop:** a 212px sidebar (Download, Library, New, Favorites, History, then Updates apart; the theme switch and Settings at the bottom). Below 768px it becomes a row across the top that names only the open page.
- **Download:** one centered column, a large account field, then rows for Media, Posted, Options and Terminal command; recent accounts as covers.
- **Library:** square albums, the user's own first, or a list. **Favorites:** a page of its own. **History:** a list by day beside the chosen run. **Settings:** tabs General, Downloads, Motion, Phones, Storage, Drive.
- **Phone:** large titles, accent text buttons in the header, a bottom tab bar (Library, Favorites, Download, History, Search), an Offline tag beside the title without a connection, Settings in the Library's ⋯, bottom sheets.

## States

- Hover: a grey `fill` behind quiet controls; the filled button brightens.
- Press: scale 0.97.
- Focus: a 3px translucent blue ring. A field inside its own box draws it on the box, never twice.
- Disabled: 40% opacity, with the reason in words nearby.
- Loading: a 12px ring spinner covers the label; the button keeps its width.
- Selected: a segmented thumb slides under the choice; a chosen phone tile gets a filled blue check.

## Motion

- Press 120ms, menus 150ms, dialogs 220ms, anything that leaves 110ms, progress 400ms: `DURATION` in `packages/shared/src/lib/motion-core.ts`, all on `ease-out`. Menus grow from their control. What a finger lets go of settles on a spring.
- Nothing moves on its own, and keyboard moves are instant.
- Under `prefers-reduced-motion` only opacity and colour change.

## Writing

- Plain, short, second person, no exclamation marks. Say **run**, **account**, **files**. Never "job", "scrape" or "extractor".
- Buttons are verbs: **Download**, **Preview files**, **Stop**, **Update**, **Run again**, **Open folder**.
- Errors say what happened and what to do: "X asked for a login. Open x.com in Firefox, sign in, then run again."
- `docs/DESIGN-RULES.md` in the repo applies to every screen and string.

## Iconography

- No icon library. The app's own inline SVG, the same drawings on the PC and the phone (`packages/shared/src/lib/icon-paths.ts`), on a 24px grid, 1.75px stroke, round caps, `currentColor`.
- Icons sit next to words. Alone only where the meaning is universal (Refresh, ⋯, theme), with an accessible name.
- No emoji and no logos of the supported sites. A site is a short word in a quiet tag (X, IG, TikTok…) beside the account's name.

## Components

Use the components in this system (`window.grabberX` in previews; in the app, React components styled from these tokens):

- `Button`: `primary` once per view, `secondary` for the alternative, `plain` for a link-like action, `ghost` for low weight, `danger` for removal.
- `Group`: the rounded box of rows everything else sits in.
- `Segmented`, `Select`, `Switch`, `TextField`: choosing and typing.
- `Disclosure`: a row that opens in place (Options, Terminal command).
- `CommandBlock`, `Status`, `LogView`, `Notice`: a run. Its counts are plain words ("18 saved"); a thin bar shows how far it is, only when the site says how much there is.
- `Alert`: a small centered question, before something is removed or stopped.
- `ContextMenu`: the app's own right-click menu, also behind every ⋯ button.
- `TabBar`: the phone's five tabs.
- `ThemeToggle`: light or dark, in the sidebar.
- `Thumbnail`, `SelectionBar`, `Toolbar`, `Lightbox`: the gallery. `stage` appears only in the viewer.

The app has more shared controls than this system shows (`Checkbox`, `Slider`, `SearchField`, `ProgressBar`, `InfoTip`, `Sheet`, dialogs…): `docs/DESIGN.md` §3 lists them.
