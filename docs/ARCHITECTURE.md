# Architecture Handoff: grabberX

A local Next.js app that builds `gallery-dl` commands from a form, runs them as child processes on
this PC, and streams progress back to the browser.

Verified against the running system on 2026-11-11: gallery-dl **1.32.19** at
`C:\tools\gallery-dl.exe`, Node **22.17.0**, npm **11.6.4**, Next.js docs for **16.4**.

---

> **How to read this.** §1-7 are the original design and §9-11 its build plan. The ADRs in §8 record what changed
> since; where an older section disagrees with a later ADR or with the code, the later one wins. In particular there
> are now more sites, the folder layout is automatic (ADR-14), and **the web phone pages (`/m`, the PWA, its service
> worker and share target) have been removed**: the Android app (ADR-18) is the only phone client, so what ADR-11,
> 12, 13, 15 and 16 say about phone pages and browser storage is history. Their gateway, permission and PC-side rules
> still hold. Since ADR-26 the PC app is in `apps/desktop/` and the phone app in `apps/mobile/`: a `src/…`, `e2e/…`
> or Next config path in an older section means the one under `apps/desktop/`.

## 1. Requirements

### Functional

| # | Requirement |
|---|---|
| F1 | Pick a site (X first; Instagram, TikTok, Bluesky, Pixiv, Reddit and "any URL", some of them marked beta) |
| F2 | Enter an account (handle or pasted profile URL) |
| F3 | Choose media: images, videos, or all |
| F4 | Optional date range (post date) |
| F5 | Choose a folder layout (presets or a custom template) |
| F6 | Advanced settings: image size (original by default), sleeps, retries, rate cap, file-size limits, stop-when-caught-up, range, metadata, overwrite, cookies, proxy |
| F7 | See and copy the exact command before running |
| F8 | Dry run ("Preview files", `--simulate`) |
| F9 | Live progress: saved / skipped / failed counts, current file, log, rate-limit waits |
| F10 | Stop a run cleanly (no orphan processes, no `.part` debris) |
| F11 | Queue runs; one run per account at a time |
| F12 | Library of accounts on disk, with one-click Update and Update all |
| F13 | History of runs with settings, command, and log |

### Non-functional

| Concern | Target |
|---|---|
| Users | One person, one PC. No accounts, no login. |
| Network exposure | `127.0.0.1` only. Never reachable from the LAN. |
| Scale | Tens of accounts, runs of up to tens of thousands of files and several GB. |
| Correctness | Never re-download (shared `archive.sqlite3` per account). Never two writers on one archive. |
| Footprint | No database server, no Redis, no Docker. One `npm run start`. |
| Resilience | An app restart must not corrupt the archive. Runs that were in progress are marked `interrupted`. |

### Constraints

- **The repo sits in the workspace root** (`D:\Photos\p\scrapper`), next to the account folders.
  No `web/` subfolder. (User requirement.) ADR-26 supersedes the second half: the apps are now in `apps/`.
- **Cannot run on Vercel or any host.** It spawns a local `.exe` and writes to `D:\`. This rules out
  serverless, Edge runtime, and the `vercel-optimize` workflow (which needs a deployed project's
  metrics). The Vercel React rules still apply to the code itself.
- gallery-dl is a **standalone PyInstaller exe**, not a Python package. It cannot be imported. It is
  only usable through its CLI.

---

## 2. High-level design

```
 Browser (localhost:3210)                         Node process: `next start -H 127.0.0.1`
┌───────────────────────────┐        ┌──────────────────────────────────────────────────────────┐
│ RSC page  /               │  HTML  │  app/page.tsx (Server Component)                         │
│  ├ <RunForm/> (client)    │◄───────┤   reads settings + library summary (fs) in parallel      │
│  │   builds JobSpec       │        │                                                          │
│  │   shows CommandPreview │        │  Server Actions (actions.ts)                             │
│  │   (same pure builder)  │ action │   startRun(spec) ─► zod validate ─► RunQueue.enqueue()   │
│  ├ <RunPanel/> (client)   ├───────►│   stopRun(id)    ─► RunQueue.stop()                      │
│  │   EventSource ─────────┼──┐     │                                                          │
└──────────────────────────┘  │     │  Route Handler  GET /api/runs/[id]/events  (SSE)          │
                               └────►│   subscribes to RunQueue events, replays buffered lines  │
                                     │                                                          │
                                     │  ┌─────────────── server/ (server-only) ──────────────┐  │
                                     │  │ RunQueue (singleton on globalThis)                 │  │
                                     │  │   per-account lock · global concurrency limit      │  │
                                     │  │   └─► Runner: spawn(gallery-dl.exe, argv, shell:false)│
                                     │  │         stdout/stderr ─► LineParser ─► RunEvent     │  │
                                     │  │ Store: .gather/settings.json, runs/<id>.json, .log │  │
                                     │  │ Library: scan media root for */archive.sqlite3     │  │
                                     │  └────────────────────────────────────────────────────┘  │
                                     └──────────────────────────┬───────────────────────────────┘
                                                                │ child process (argv array)
                                                                ▼
                                            C:\tools\gallery-dl.exe ──► x.com (Firefox cookies)
                                                                │
                                                                ▼
                                            D:\Photos\p\scrapper\<acct>\{Image,Video}\, archive.sqlite3
```

### The one shared piece: `buildCommand(spec, settings) → Step[]`

A **pure function** in `packages/shared/src/lib/command.ts` with no Node imports. The client imports it for the live
preview, and the server imports it to actually spawn. Because both use the same code, the preview
can't drift from what runs. The server never trusts the client's argv: it rebuilds argv from the
validated `JobSpec`.

---

## 3. Data model

```ts
// packages/shared/src/lib/spec.ts: shared, validated with zod on the server
type SiteId = 'x' | 'instagram' | 'tiktok' | 'bluesky' | 'pixiv' | 'reddit' | 'url'
type Media = 'images' | 'videos' | 'all'
type Layout =
  | { kind: 'byType' } | { kind: 'byTypeYear' } | { kind: 'byMonth' } | { kind: 'flat' }
  | { kind: 'custom'; template: string[] }

interface JobSpec {
  site: SiteId
  account: string            // normalized handle, or full URL when site = 'url'
  folder?: string            // override for <acct> (reserved names, renames)
  media: Media
  dateFrom?: string          // ISO yyyy-mm-dd
  dateTo?: string
  layout: Layout
  simulate: boolean          // "Preview files"
  advanced: {
    imageSize: 'orig' | 'large' | 'medium'
    sleepRequest?: number; sleep?: number; sleep429?: number
    retries?: number; limitRate?: string
    filesizeMin?: string; filesizeMax?: string
    abortAfterSkipped?: number   // -A N; null = off
    range?: number               // --range 1-N
    retweets: boolean; replies: boolean
    writeMetadata: boolean; noSkip: boolean
    cookies: { browser: 'firefox' | 'chrome' | 'edge' | 'none'; profile?: string }
    proxy?: string
  }
}

interface Step { label: 'images' | 'videos' | 'all'; argv: string[] }

type RunStatus = 'queued' | 'running' | 'stopping' | 'done' | 'failed' | 'stopped' | 'interrupted'

interface Run {
  id: string                 // time-sortable, e.g. 2026-11-11T09-14-02_username
  spec: JobSpec
  steps: Step[]
  status: RunStatus
  stepIndex: number
  counts: { saved: number; skipped: number; failed: number }
  startedAt?: string; endedAt?: string
  exitCode?: number
  errorKind?: 'auth' | 'notFound' | 'rateLimit' | 'diskFull' | 'binaryMissing' | 'unsupported' | 'browserCheck' | 'unknown'
}

type RunEvent =
  | { t: 'status'; status: RunStatus; stepIndex: number }
  | { t: 'file'; kind: 'saved' | 'skipped'; path: string }
  | { t: 'log'; level: 'info' | 'warning' | 'error'; line: string }
  | { t: 'wait'; reason: 'rateLimit'; seconds: number; attempt: number; of: number }
  | { t: 'counts'; saved: number; skipped: number; failed: number }
```

### Persistence: plain files under `.gather/` (git-ignored)

```
.gather/
  settings.json            gallery-dl path, media root, cookie browser/profile, defaults
  runs/<id>.json           Run record, written on status change (atomic: write tmp → rename)
  runs/<id>.log            raw stdout+stderr, appended as it streams
  cleared-phone-runs.json  a phone's runs that were cleared while their files were still arriving
  backups/                 gallery.json as it was on each of the last 14 days it changed
  rate-limits.json         requests per site in this window, its budget and any cooldown (ADR-29)
  update-checks.json       when each account was last up to date, the X List's members, a check under way
  walks/<hash>.json        an account's folders and files (ADR-30)
  captions.sqlite3         posts' captions, for the search and the viewer (ADR-31, ADR-53)
  captions/<run>.jsonl     captions a download notes down, taken into the database when it ends
  similar.sqlite3          what each picture looks like, for More like this (ADR-54)
```

History reads `runs/*.json` (200 small files at most, pruned by the retention setting).
`captions.sqlite3` holds the only copy of captions that downloads noted down, so Storage never clears it. `similar.sqlite3` can
be made again and can be cleared. Files left half written by an app that was closed are deleted after an hour (`stale-temps.ts`). gallery-dl's archives are **never opened for
writing**.

---

## 4. Command builder: UI → gallery-dl flags

| UI | Flag(s) | Notes |
|---|---|---|
| Site X + account | URL `https://x.com/<acct>/media` | |
| Media: images | `-o extractor.twitter.videos=true --filter "extension in ('jpg','jpeg','png','webp','gif')"` | Same as the commands in AGENTS.md |
| Media: videos | `-o extractor.twitter.videos=true --filter "extension in ('mp4','webm','mov','m4v')"` | |
| Media: all | One step with both filters and `-P directory` (ADR-29) | Two **sequential** steps with `--range`, or with `-T` and no cutoff: both count files of one kind |
| Date from / to | `--date-after`, `--date-before` | `--date-after` also ends extraction early on date-ordered feeds |
| Layout | `-o 'directory=[...]'` JSON | Built with `JSON.stringify`, so quoting is always valid (the single-quote bug in AGENTS.md can't happen) |
| Archive | `--download-archive <root>/<acct>/archive.sqlite3` | **Always** added; not a user option |
| Image size | `-o extractor.twitter.size=["orig"]` (only when not `orig`) | Default is already `orig` |
| Retweets / replies | `-o extractor.twitter.retweets=…`, `-o extractor.twitter.replies=…` | |
| Sleeps | `--sleep-request`, `--sleep`, `--sleep-429` | Omitted when 0 / default |
| Retries | `-R N` | |
| Bandwidth | `--limit-rate` | |
| File size | `--filesize-min`, `--filesize-max` | |
| Stop when caught up | `-T N` | Default on for accounts already on disk |
| Only newest N | `--range 1-N` | |
| Metadata | `--write-metadata` | |
| Overwrite | `--no-skip` | |
| Cookies | `--cookies-from-browser firefox[:profile]` | |
| Proxy | `--proxy` | |
| Preview files | `--simulate` | Prints the would-be files, writes nothing |
| (always) | `--no-colors` | Clean lines for the parser (see §5) |

Per-site differences (URL shape, which media flags exist, whether size options exist) live in one
**site registry**, `packages/shared/src/lib/sites.ts`: `{ id, label, urlFor(acct), handlePattern, mediaOptions(media),
supportsSize, beta }`. Adding a site means adding one entry.

The media root is passed as `-d <root>` plus an explicit `directory`, so the global
`%APPDATA%\gallery-dl\config.json` default (`["{user[name]}"]`) is always overridden, as AGENTS.md
requires.

---

## 5. Running gallery-dl

### Spawn

```ts
spawn(settings.galleryDlPath, step.argv, {
  cwd: settings.mediaRoot,
  shell: false,          // argv array, no shell parsing, so no injection via handles or templates
  windowsHide: true,
  env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
})
```

`PYTHONUNBUFFERED` makes lines arrive as they happen instead of in 4 KB bursts. `PYTHONIOENCODING`
keeps non-ASCII filenames intact. **Not yet verified for this exe:** some PyInstaller builds ignore
`PYTHON*` variables. Step 2 of §9 checks this. If lines arrive in bursts, counts still end correct,
only less smooth; record that and decide then whether it matters.

### Parsing output (line by line, `readline` on each stream)

| Stream | Pattern | Event |
|---|---|---|
| stdout | starts with `# ` | `file/skipped` |
| stdout | any other path line | `file/saved` |
| stderr | `[<category>][warning] …` | `log/warning`; if it mentions `429` / rate limit, also `wait` |
| stderr | `[<category>][error] …` | `log/error`; classify into `errorKind` by keyword (`login`/`401` → auth, `not found`/`suspended` → notFound, …). gallery-dl's own `Unsupported URL` is not counted: the page is read instead (ADR-42) |
| exit | code 0 | `done`; non-zero → `failed` |

The patterns above are gallery-dl's default output. **Smoke-test them first (§9 step 2).** If they
prove fragile, switch to explicit markers with `--Print "after:@@S {_path}"` and
`--Print "skip:@@K {_path}"` and parse only `@@` lines. The parser is a pure function
`parseLine(stream, line) → RunEvent | null`, so the switch touches one file.

### Stop (Windows-specific)

The PyInstaller one-file exe **starts a second process** (a bootloader that unpacks and runs the real
interpreter). `child.kill()` only kills the bootloader, which would leave the downloader running and
holding the SQLite lock. Stop therefore runs:

```
taskkill /PID <pid> /T /F        # /T = whole process tree
```

then deletes `*.part` files under `<root>/<acct>/` (the cleanup step from AGENTS.md), then marks the
run `stopped`.

### Queue and locks

- `RunQueue` holds `queued` runs in memory and persists each `Run` record.
- **Rule:** at most one running run per account, and a global limit of 1 by default
  (setting, range 1–3). See ADR-4.
- On app start, any record still `running`/`stopping` becomes `interrupted`, and its account folder
  gets the `.part` sweep. Only the process that holds `.gather/queue.lock` (its pid, taken over when
  that process is gone) does this, so a second process importing the queue, such as `next build`
  while a download runs, leaves live records and files alone.

### Singleton survives dev reloads

```ts
const g = globalThis as unknown as { __gatherQueue?: RunQueue }
export const runQueue = (g.__gatherQueue ??= new RunQueue())
```

Without this, every hot reload in `next dev` would create a new queue and lose track of the running
child processes. (This is the deliberate exception to `server-no-shared-module-state`: the state is
process-wide by design, not per-request.)

---

## 6. Next.js structure

### 6.1 Folder layout (repo = workspace root)

The layout the app was built with. ADR-26 has today's: this `src/` tree and the Next, TypeScript and PostCSS configs
are under `apps/desktop/`.

```
D:\Photos\p\scrapper\
├─ AGENTS.md  .claude/                                    (existing tooling, unchanged)
├─ username/  yearacct/  …                                 (media, git-ignored, never touched by the build)
├─ docs/                     DESIGN.md · ARCHITECTURE.md · design-system/ (tokens, brand book, component specs)
├─ src/
│  ├─ app/
│  │  ├─ layout.tsx          fonts (next/font), top bar
│  │  ├─ globals.css         tokens (@theme) + base styles
│  │  ├─ page.tsx            Run (RSC shell)
│  │  ├─ actions.ts          'use server': startRun, stopRun, saveSettings
│  │  ├─ library/page.tsx
│  │  ├─ history/page.tsx
│  │  ├─ history/[id]/page.tsx
│  │  ├─ settings/page.tsx
│  │  └─ api/
│  │     ├─ runs/[id]/events/route.ts   SSE
│  │     └─ open-folder/route.ts        POST → explorer.exe <path>
│  ├─ components/            run-form.tsx, run-panel.tsx, icons.tsx,
│  │                         ui/ (the 11 design-system components, one file each: button.tsx, text-field.tsx, …)
│  ├─ lib/                   shared, no Node APIs: spec.ts, sites.ts, command.ts, parse-line.ts, format.ts
│  └─ server/                'server-only': run-queue.ts, runner.ts, store.ts, library.ts, paths.ts
├─ public/                   favicon only
├─ (src/proxy.ts)            Host-header guard (see §7). Must sit inside src/, or Next ignores it.
├─ next.config.ts  tsconfig.json  postcss.config.mjs  package.json
├─ .gather/                  runtime state (git-ignored)
├─ .next/  node_modules/     (git-ignored)
```

Using `src/` keeps everything the app owns inside one folder, apart from the root config files, so
the workspace root stays readable and `.gitignore` only needs to re-include `src/`, `public/`, `docs/`.

### 6.2 Living next to gigabytes of media

| Risk | Mitigation |
|---|---|
| `next build` output tracing follows a dynamic `fs` path and pulls account folders into the trace | Media paths come from `settings.mediaRoot` at runtime, never from `path.join(process.cwd(), …)` in module scope. Add `outputFileTracingExcludes: { '*': ['./*/Image/**', './*/Video/**', './**/*.sqlite3'] }` in `next.config.ts` (rule `bundle-analyzable-paths`). |
| Dev server file watcher walks the media folders | `tsconfig.json` `include: ["src", "next-env.d.ts", …]`, not `**/*`. Turbopack only follows the import graph. Verify in step 1 by watching CPU on `next dev`. |
| An X handle equal to an app folder (`src`, `public`, `docs`, `node_modules`, `.next`, `.gather`) | `paths.ts` has a `RESERVED` set; such runs require the *Folder name* override. Library only lists folders that contain `archive.sqlite3`. |
| Path traversal through the account or folder field | Handle validated by the site regex. Folder override must match `^[A-Za-z0-9_.-]{1,64}$`. Final path is resolved and must start with `mediaRoot + sep`. |
| `.gitignore` rule `/*/` hides the new source folders | Add `!/src/`, `!/public/`, `!/docs/` (`docs/` is already done). |

### 6.3 Rendering and data flow (Vercel React rules applied)

| Concern | Choice | Rule |
|---|---|---|
| Pages | Server Components by default. Only the form, run panel, copy button, and library filter are client components. | `server-serialization` |
| Initial data | `page.tsx` fetches settings, the library summary, and the active run with `Promise.all` | `async-parallel` |
| Library scan | Folder stats (file counts, sizes) can take seconds on large accounts. Stream them: the table shell renders now, and a `<Suspense>` boundary fills sizes in. Results are memoized per account with mtime as the key. | `async-suspense-boundaries`, `server-cache-lru` |
| Starting a run | Server Action, then `revalidatePath('/history')` | |
| Live progress | Route Handler returning a `ReadableStream` as `text/event-stream`, with `export const dynamic = 'force-dynamic'` and `runtime = 'nodejs'`. On connect it replays the run's buffered events (last 500 lines + counts), so a reload or a second tab catches up. | |
| Client progress state | Counters are batched: events accumulate in a ref and are flushed to state with `requestAnimationFrame`. That gives at most 60 renders/s even when thousands of `#` skip lines arrive. | `rerender-use-ref-transient-values`, `rerender-transitions` |
| Command preview | Derived during render from form state with `buildCommand`. No effect, no extra state. | `rerender-derived-state-no-effect` |
| Long logs | `content-visibility: auto` on log rows. The panel keeps only the last 500 lines; the full log is on the History page. | `rendering-content-visibility` |
| Imports | Direct file imports, no `index.ts` barrels. `ui/` components imported one by one. | `bundle-barrel-imports` |
| Fonts | `next/font/google` for Schibsted Grotesk + Fragment Mono, `display: 'swap'`, subsets `latin` | `server-hoist-static-io` |

Why SSE and not WebSockets: traffic only flows one way (server → browser), SSE works with a plain
Route Handler, reconnects on its own, and needs no extra server or package.

---

### 6.4 Gallery speed

The grid never waits on decoding or on a header scan it has done before:

- **Media index** (`apps/desktop/src/server/media-index.ts`). One JSON file per folder under `.gather/index/`, keyed by the
  folder path: each file's size, modified time, image width and height, and video length. An entry counts only
  while size and modified time match. The page reads it without opening any media file; `/api/media/dims` fills
  the gaps by reading the first 64 KB of each new image (`apps/desktop/src/server/image-size.ts`, falling back to `sharp`).
- **Thumbnail gate** (`apps/desktop/src/server/thumbs.ts`). At most three decodes at once, grid requests (`now`) ahead of the
  warmer (`idle`, one slot at most), and two callers asking for the same thumbnail share one decode. `sharp` runs
  two libvips threads per image. The Electron shell raises `UV_THREADPOOL_SIZE` to 16 for the server, because
  file reads and `sharp` share libuv's pool and the default four let a big folder starve page loads.
- **Warmer** (`apps/desktop/src/server/thumb-warmer.ts`). After a real run (the queue's sweep emits `folderChanged`) and once
  15 s after start, it walks each account, completes the index and builds missing 480 px thumbnails newest first,
  pausing while the grid is asking. It stops after 768 MB a day, and at 85% of the cache's limit (Settings →
  **Space for thumbnails**, 1 GB unless changed) makes only what was added in the last 24 hours. A full cache drops the
  thumbnails used longest ago first; one made ahead of time counts as old as its file (ADR-30).
  `GATHER_NO_WARM=1` turns it off (tests). The phone asks for the same 480 px size, so one warm folder serves both
  clients; a 240 px request would decode every tile again on the phone. The gate and the media index are kept on
  `globalThis`, because Next can load those modules in more than one chunk and the grid, routes and warmer must
  share one copy.
- **Browser cache.** Thumbnail URLs carry `v=<size-mtime>`; the route answers those with
  `cache-control: immutable`, so a second visit makes no requests at all.
- **Video posters.** Without ffmpeg, the first time a desktop video tile loads its metadata the browser draws the
  frame on a canvas and posts it with the length to `/api/media/poster`. The server decodes and re-encodes it with
  `sharp` (at most 2 MB in, 480 px out), so only a real image lands in the cache. When `ffmpeg` is available
  (from source on PATH; the packaged app only via `GATHER_FFMPEG`), the warmer captures one frame per video in
  the background, stores it the same way, and records its length for the duration badge, so both clients get a
  cached poster without opening a video. The mobile gateway blocks the poster POST: a phone tile with no poster
  yet shows the first frame from a muted, metadata-only `<video>` instead, so the phone stays read-only.
- **Run panel.** Log lines carry a stable id, so a capped 500-line log adds and removes one node per line instead
  of rewriting all of them every frame. Library sizes are counted in batches of 64 `stat` calls, and an account
  with an active run is recounted at most every 15 s.

## 7. Security (local but not careless)

| Threat | Control |
|---|---|
| Another device on the LAN uses the app | `next start -H 127.0.0.1 -p 3210` in the `start` script. Never `0.0.0.0`. |
| A malicious website in the same browser fires requests at `localhost:3210` (CSRF / DNS rebinding) | Server Actions check `Origin` against `Host` out of the box. `proxy.ts` also rejects any request whose `Host` is not `127.0.0.1:3210` / `localhost:3210`, which blocks DNS rebinding for Route Handlers too. |
| Shell injection through form fields | `spawn` with an argv array and `shell: false`. zod validation. Templates only allow `{key}` / `{key:%fmt}` tokens from an allowlist. |
| A phone, or someone on the Wi-Fi, gets the Google sign-in or the Drive keys | Off per phone by default. Sent only while that phone's switch is on, encrypted to the key that phone sent with its one-time pairing code (ADR-37). |
| Another program or Windows user on this PC drives the app over loopback | The shell makes a key at each launch (`GATHER_LOCAL_KEY`) and adds it to its window's requests; `proxy.ts` refuses the rest, `/api/health` aside. The gateway adds it to what it passes on. `npm run dev` sets no key. |
| A web page asks which files the user has, with an `<img>` at loopback | `proxy.ts` refuses a request whose `Sec-Fetch-Site` is another site. |
| A phone makes the PC fetch from its own network | A phone's **Other URL** run must resolve to public addresses (`public-url.ts`). Redirects are not checked. |
| A page makes the PC ask its router, or a program on the PC, for something | The page reader takes no address that is a private IP or a local name, unless it is the page's own host (ADR-42). |
| Leaking cookies | The app never reads or stores the browser's cookies; gallery-dl reads Firefox directly. The page window keeps its own (ADR-43), and hands them to a run in a file that is deleted with it. Logs are written as-is, but the run-detail page masks values that look like `auth_token=` / `ct0=`. |
| Writing outside the media root | Path resolution check (§6.2). |

---

## 8. Architecture decision records

### ADR-1: Next.js app in the workspace root (not a subfolder)

- **Decision:** Next.js 16 project files live directly in `D:\Photos\p\scrapper`, with app code under `src/`.
- **Why:** User requirement. Also, the media folders and the app share one root path, which keeps
  `mediaRoot` the default.
- **Trade-offs:** Account folders and framework folders share a namespace (reserved-name guard
  needed). `.gitignore` must re-include source folders. AGENTS.md's "not a code repo" line becomes
  outdated and must be updated when scaffolding.
- **Superseded in part:** ADR-26 moved the app to `apps/desktop/`. The repo root is still the default `mediaRoot`.
- **Revisit if:** media moves to another drive; just change `mediaRoot` in Settings.

### ADR-2: Shell out to the CLI; don't reimplement extraction

- **Decision:** Drive `gallery-dl.exe` through `child_process.spawn`. No Python bridge, no port of extractors.
- **Why:** gallery-dl is a frozen exe (it can't be imported), its 287 site modules are maintained
  upstream, and `gallery-dl -U` keeps them current. Its CLI is a stable contract.
- **Trade-offs:** Progress comes from parsing text output, and there is no total count up front.
  Mitigated by a single pure parser and the `--Print` marker fallback.
- **Rejected:** gallery-dl's `-S` server mode (it only accepts URLs, so per-run options and
  per-run progress are lost); running in Docker (adds a daemon for one exe).

### ADR-3: Plain JSON files for state, not a database

- **Decision:** `.gather/settings.json` plus one JSON and one log file per run.
- **Why:** One user, at most hundreds of records, no queries beyond "list recent". No native module
  to compile (better-sqlite3), and nothing experimental (`node:sqlite`).
- **Trade-offs:** No cross-run queries (for example "total GB downloaded this month"). Library
  stats come from the file system instead.
- **Revisit if:** History needs search or aggregation. Then move to `node:sqlite` in `.gather/gather.db`.

### ADR-4: Queue with per-account lock and a global concurrency limit

- **Decision:** One run per account at a time (hard rule). Global limit **1** by default, adjustable up to 3.
- **Why:** Two writers on one `archive.sqlite3` hit SQLite lock errors (AGENTS.md). Runs for
  different accounts share the same logged-in X session and the same rate-limit budget, so
  parallel runs mostly trigger 429s sooner rather than finishing faster.
- **Trade-offs:** "Update all" over many accounts is serial and slow. Acceptable for a background task.
- **Revisit if:** previews feel slow behind long downloads (see §8.1).

#### 8.1 Scheduling rule

Strict on purpose: previews (`--simulate`) wait like downloads, because gallery-dl still opens the
account's `archive.sqlite3` to read it. Letting previews skip the account lock or the global limit
is a one-line change here if the wait becomes annoying.

```ts
// apps/desktop/src/server/run-queue.ts
function canStart(next: Run, running: Run[], limit: number): boolean {
  return running.length < limit && !running.some((run) => sameFolder(run, next));
}
```

### ADR-5: SSE Route Handler for progress

- **Decision:** `GET /api/runs/[id]/events` streams `RunEvent`s as Server-Sent Events. The client
  uses `EventSource`.
- **Why:** One-way data, built-in browser reconnect, works in a Route Handler with Web Streams (Next 16.4 docs).
- **Rejected:** Polling (laggy, wasteful during 10k-file runs). WebSockets (need a custom server,
  which conflicts with `next start`).

### ADR-6: Tailwind v4 tokens + own components, no component library

- **Decision:** Tokens from the design system's `tokens.json` go into `globals.css` via `@theme`.
  The 11 design-system components are written by hand with the props in its `index.d.ts`, on native
  elements (`details`, radios, `input type="date"`). No shadcn/ui, no date-picker or icon library.
  (ADR-34 later added shadcn/ui as a look of its own.)
- **Why:** The look (monochrome, hairlines, no tints or pills) is the opposite of shadcn's defaults,
  so restyling it would cost more than writing ~11 small components. Native elements give keyboard and
  screen-reader support for free. `create-next-app` for Next 16 sets up Tailwind v4 by default. (The
  Tailwind v3 note in your global CLAUDE.md is about the Laravel stack.)

### ADR-7: Not deployable; local `next start`

- **Decision:** Production mode is `next build && next start -H 127.0.0.1 -p 3210`, started by hand or
  from a Windows shortcut. No Vercel project. End users get the same server inside the Electron
  installer (ADR-9).
- **Why:** The app spawns a local exe and writes to a local drive.
- **Consequence:** `vercel-optimize` does not apply. Performance work follows the Vercel React rules
  in the codebase.

---

### ADR-8: Cache Components off

- **Decision:** `apps/desktop/next.config.ts` has no `cacheComponents` and no `partialPrefetching`, although the
  Next 16.4.6 `create-next-app` template enables both.
- **Why:** With Cache Components on, Next 16 removes the `dynamic` and `runtime` route segment
  exports, so the SSE handler in §6.3 (`dynamic = 'force-dynamic'`, `runtime = 'nodejs'`) would fail
  the build. Every page here reads live process and file system state, so there is nothing worth
  prerendering or caching across requests.
- **Revisit if:** the app ever serves slow-changing data worth caching. Then adopt `use cache` per
  function and drop the segment exports from the SSE route.

### ADR-9: Windows installer with Electron

- **Decision:** `electron-builder` (NSIS, per-user) wraps the Next `standalone` output. The Electron main
  process (`electron/main.cjs`) uses loopback port 47821 (any free one if taken; a fixed port keeps `localStorage`), starts `server.js` as a utility process and
  loads it in a window. `gallery-dl.exe` ships as a pinned, SHA-256-checked seed and is copied to
  `%APPDATA%\gatherin` on first run, where `gallery-dl --update` can replace it. A new release of grabberX puts its own over an older copy
  (`seedGalleryDl`), because a copy nobody renews misses files without a word.
- **Why:** Users get a double-click install with no Node, no terminal and no `npm run`. The server code is
  unchanged; only paths, the port and the first-run flow became configurable (`apps/desktop/src/server/env.ts`).
- **Consequences:** App files (`resources/`) are replaced on update and never hold data. State lives in
  `GATHER_HOME` (`%APPDATA%\gather`), the library in a user-chosen folder; the uninstaller keeps both.
  Quitting sends the server a `shutdown` message (`apps/desktop/src/server/shutdown-hook.ts`) because Windows has no
  SIGTERM. Packaged mode (`GATHER_PACKAGED=1`) refuses to fall back to `process.cwd()`.
- **Revisit if:** the size (~175 MB installer, ffmpeg included) matters; the alternative is a Node-less shell such as Tauri
  with a smaller sidecar, at the cost of Rust glue.

### ADR-10: Parallel downloads as several gallery-dl processes on one profile

- **Decision:** A step can run as 2 to 128 gallery-dl processes ("workers") on the same profile. Worker *i* of
  *N* gets `--range i::N` (every Nth file, counted after the extension filter) and its own
  `downloader.part-directory` (`<acct>/.gather-parts/w<i>`). All workers share the step's folder and the
  account's `archive.sqlite3`. The first four start 1 s apart and the rest 0.4 s
  apart (`apps/desktop/src/server/workers.ts`); past the first four, the next one waits while the PC has less than 1 GB of memory
  free. There are never more workers than files asked for (`workerCount`). Stop stops every worker and
  keeps the rest from starting; the step fails if any worker fails, but the others finish. Log lines are
  tagged `[i/N]`; counts add up into the one run.
- **Why:** gallery-dl downloads one file at a time and has no option for more. Sites that do not limit their
  listing (Bluesky, a generic URL) are bound by per-file latency, so N processes are close to N times faster
  (measured: 40 Bluesky images, 34 s with one process, 19 s with four).
- **Safety (audited 2026-11-12 against gallery-dl 1.32.19's source):**
  - The archive is opened with `sqlite3.connect(timeout=60)` in autocommit mode; each file adds one
    `INSERT OR IGNORE`. A 4-process stress test with gallery-dl's exact calls wrote every entry once, with no
    errors; the worst lock wait was 3 to 7 s with no download time between writes (0.13 s with 20 ms
    between files). A real 4-worker download wrote 40 files and 40 archive rows, and a second pass skipped all 40.
  - Slices cover each file exactly once (checked with `-g` and `--simulate` through the profile URL).
  - With a `--filter`, the range counts plainly instead of using the extractor's skip shortcut, so every
    worker numbers the same files; a step without a filter gets `--filter True`.
  - gallery-dl creates a missing folder without `exist_ok`, so two workers can race on a new folder: the
    queue creates the step's folder first, and only layouts with fixed folders (By type, Flat) may run in
    parallel.
  - New posts during a run can shift the numbering so two workers reach one file together; separate part
    folders mean they never write the same `.part` file (one finishes, the other's rename replaces it with the
    same bytes). A file missed by the shift is picked up by the next run.
- **128 after 1.2.11** (it was 4): each worker is a process that unpacks itself and has memory of its own, so a high number helps
  only with many small files on a fast disk and line. The stress test above covered 4 processes; the archive's 60 s lock wait is
  what holds many more together, and more than 4 has not been measured.
- **Consequences:** Each worker lists the whole profile, so N workers make N times the listing requests;
  `SiteDef.parallel` keeps it off for X, Instagram, Pixiv and Reddit, also when one of their pages is pasted
  as an "Other URL" (`siteForUrl`). A blocked count stays in the form but never reaches the run spec. A preview
  creates no folder; if creating the folder fails, the step runs as one process and logs why. "Stop when
  caught up" counts per worker.
- **Revisit if:** gallery-dl gains in-process parallel downloads, or a site proves to rate-limit the listing.

### ADR-11: Read-only mobile gateway on private networks

- **Decision:** An opt-in gateway (`apps/desktop/src/server/mobile/`) can listen on `0.0.0.0:3211` (`GATHER_MOBILE_PORT`) and forward a strict
  allowlist to the app on `127.0.0.1:3210`. The desktop app, its Server Actions and every write route are never reachable through
  it: only `GET`/`HEAD` for the `/m` pages, `/api/media`, `/api/media/poster` and static assets, `POST /api/media/zip` (a read-only
  zip download, same-origin only), plus two `POST` routes the gateway answers itself (pair, logout) and the opt-in routes of ADR-12 and ADR-15. Anything else is a 404. Phones pair with a one-time QR token and then hold a per-device,
  hashed, revocable session cookie.
- **Why:** The owner wants to browse the PC's library from Android. Opening port 3210 would expose Run, Stop, Settings and
  open-folder to the network. A gateway makes the exposed surface one small, testable file, and Next stays as it is.
- **Supersedes in part:** ADR-7's "local only" still holds for the desktop UI and for `apps/desktop/src/proxy.ts`. It no longer holds for the
  gateway, which is off by default.
- **Rules:** Only loopback, RFC1918, tailnet (`100.64.0.0/10`) and IPv6 link-local/ULA peers are served; others are closed at connect.
  The `Host` header is never an authorization check. The gateway is not a firewall: the token and cookie decide access.
- **Revisit if:** the library becomes more sensitive (per-device account lists), or a native app is needed (offline, bulk save).

### ADR-12: Opt-in remote downloads from paired phones

- **Decision:** A paired phone can be granted a per-device `canDownload` flag (off by default, stored in `.gather/devices.json`,
  toggled per phone in desktop Settings → Phones). When enabled for that phone's session cookie, the gateway allows
  `POST /m/api/downloads` and `POST /m/api/downloads/stop` (for phone-started runs only,
  reusing `RunQueue.stop` with `taskkill /T /F` and `.part` cleanup), alongside session-only `GET /m/api/downloads`, `/m/download`,
  `/m/share`, and the PWA `share_target` in `src/app/manifest.ts`.
- **Scope (parity with the desktop):** `/m/download` renders the desktop `RunForm`, so a phone can start anything the
  desktop Run screen can: every site, **Other URL**, dates, layouts, folder names, and Advanced options. The request body is
  one of `{ mode: "run", spec }` (the form's `JobSpec`), `{ mode: "account", site?, account, kind }` and
  `{ mode: "link", url, kind }` (share sheet shortcuts filled from the PC's default settings), or `{ mode: "post", url }`
  (single X post). All four end in `prepareRunSpec` (`apps/desktop/src/server/run-request.ts`): `parseJobSpec`, `validateAccount`,
  `folderNameFor` and the reserved-name check, the exact path the desktop `startRun` action takes. Read-only
  `GET /m/api/downloads/hint` returns the same account hint the desktop form shows.
- **Why:** Lets the owner share a link from any app or fill in the full Run form on a paired phone and have the PC download
  straight into its library, without exposing desktop Server Actions or settings to the network.
- **Accepted risk:** **Other URL** lets a phone with `canDownload` make the PC's gallery-dl fetch any http(s) address,
  including hosts on the home network. The owner chose desktop parity over limiting it; the per-device switch is the guard,
  so grant it only to your own phones. The phone cannot change `galleryDlPath`, `mediaRoot` or any setting.
- **Supersedes in part:** Supersedes ADR-11's strictly read-only rule for `/m/api/downloads` and `/m/api/downloads/stop` only.
  Every write checks same-origin, `application/json`, a live session cookie, and `canDownload === true` before
  `prepareRunSpec`; an X post link is rebuilt into its canonical URL. All desktop routes remain blocked and proxied requests
  still strip cookies/origin.
- **Revisit if:** phones need per-phone run isolation, or Other URL should be limited to public hosts.

### ADR-13: Offline phone gallery

> The automatic copies, the plan and the engines that made and collected them are gone (ADR-40). The library index, the
> thumbnail route, how a copy is made and its folder still work as told here.

- **Decision:** Paired phones can opt into a browsable offline copy of the PC library when enabled in PC Settings →
  **Offline on phone** (`.gather/offline.json`, version 2, `enabled: false` by default: `accounts: "all" | string[]`,
  `includeImages`, `includeVideos`, `selection: "all" | "newest"` with `newestCount`, `quality: "high" | "balanced" | "compact"`,
  `phoneBudgetMB`, `pcCacheMB`, `onlyWhenPluggedIn`, `pauseImages`, `pauseVideos`, `gpuAllVideos`, `cacheDir`). A file written by the first version still loads; its
  `image`, `video` and `prepareInBackground` keys are ignored. The **PC prepares, the phone collects**, and neither side
  waits for a button:
  1. **Library index** (`GET /m/api/offline/index`, session-protected, allowlisted in `classifyRoute`): included accounts and
     per-file metadata (`listAccounts` plus the `.gather/index/` dimensions and durations, cached by directory signature,
     invalidated on `folderChanges` or a settings change) with a strong `ETag` (`If-None-Match` → `304`) and `?since=`
     deltas. It says what exists and says nothing about copies. The phone keeps it in IndexedDB (`gather-m-offline`).
  2. **Thumbnails** (`GET /m/api/offline/thumb`): 320 px WebP images and video posters under `.gather/offline-thumbs/`
     (512 MB cap). The engine builds them ahead of the phone, newest first, in a lane of their own, so a first sync finds
     them ready. They are cheap, so they are also made while a `gallery-dl` run is active. Without ffmpeg a video
     thumbnail answers `404`; when neither `sharp` nor ffmpeg can encode an image the route answers `501` and the phone
     resizes it in a `<canvas>`. The phone caches them in `gather-m-offline-thumbs-v1`.
  3. **Offline app shell** (`/m/offline`): client-rendered gallery reading only IndexedDB and Cache Storage. `public/m/sw.js`
     (`gather-m-shell-v3`) precaches it and its `/_next/static/*` chunks and serves `/m/offline` from that cache first.
     Any other `/m` navigation goes to the PC, with a `HEAD /manifest.webmanifest` beside it: if the page fails, or that
     request gets no reply in 3 s, the worker redirects to `/m/offline?from=...`. Waiting for the page to fail is not
     enough, because an unreachable PC leaves the request hanging for minutes. API responses are never cached by the
     worker on its own. `src/lib/offline-sw.test.ts` keeps the worker's cache names equal to `packages/shared/src/lib/offline.ts`, and
     `offline-sw-pages.test.ts` runs the worker against a silent PC.
  4. **Offline copies**, in three parts:
     - **The PC engine** (`apps/desktop/src/server/offline/engine.ts`, one `OfflineEngine` on `globalThis`, started by
       `instrumentation.ts`, stopped by the shutdown hook). While offline sync is on it works by itself: it computes a
       **plan**, the newest files of the included accounts that fit `min(phoneBudgetMB, pcCacheMB)`, and makes the copies in
       plan order. An image lane (1 worker, 2 above 4 CPUs), a video lane (1 worker) and a thumbnail lane run
       independently; ffmpeg (videos and thumbnails) runs at below-normal priority, picture encoding inside the app process.
       It looks at the library again every 30 s and on every folder change or
       settings change; a phone's request for a missing copy moves that file to the front of its lane. The video lane
       waits while a `gallery-dl` run is active or `pauseVideos` is on; `pauseImages` holds the image lane the same way (both abort the work in progress); both lanes wait on battery when `onlyWhenPluggedIn` is on
       (`Win32_Battery`, cached 60 s; a PC without a battery counts as plugged in). Changing the quality aborts the
       conversion in progress and starts over; copies of another quality stay on disk until `pcCacheMB` needs the room
       (`DerivativeCache.prune`, oldest first, never a file the plan still wants). Switching the feature off empties the plan
       and stops the work but does not delete the copies; they leave the same way, when the room is needed.
     - **Copies** (`<state folder>/offline-files/` by default, or `cacheDir` when set; `cache.ts`). `cacheDir` is desktop-only: it is not in
       `offlineSettingsPatchSchema` (a phone must not choose a path) and is set by `saveOfflineCacheDirAction`, which stops the engine,
       moves the copies (`moveOfflineCopies`, copy and delete across drives) and restarts it. The cache reads it synchronously through
       `applyOfflineCacheDir`, mirrored on `globalThis` each time settings are read: keyed by `sha1(account/path | v | presetId)` with preset ids
       `img-v2-<quality>` and `vid-v2-<quality>`, written through a temporary name so a half-written copy is never
       listed. The `<hash>.jpg` copies of the first version are deleted when the folder is first read. A file that is already efficient is not copied at all: a marker file `<key>.<size>.<ext>.pass` (video) or `.asis` (picture) records that
       the original is the copy. For a picture the engine encodes AVIF with `sharp` and compares it with the original by
       block SSIM; a result below the quality's floor is retried once at +8 quality, and WebP is the fallback. The copy is
       kept only if it is under 85% of the original. Animated pictures and pictures under 48 KB pass unchanged. For a
       video, the engine reads the stream details from ffmpeg's own output and decides: pass an H.264 yuv420p MP4 that is
       small enough, remux the same streams into an MP4 when only the container is wrong, otherwise encode H.264 with
       `+faststart`, CRF by quality, short-edge scaling (never up), fps capped at 60, and AAC audio copied when it is
       already AAC at 192 kbps or less in stereo. The graphics card encodes only videos over 240 s unless `gpuAllVideos` is on, where waiting matters
       more than the extra size. Measured on a 4K 20 Mbps clip: 1080p at CRF 23 came out at about 27% of the source (VMAF
       about 96), CRF 25 at about 22% (VMAF 94). Re-encoding a clip that was already small could make it bigger, which is
       why the pass and remux paths exist.
     - **ffmpeg ships with the app** (`build/ffmpeg/ffmpeg.exe`, fetched and SHA-256-checked by
       `scripts/fetch-ffmpeg.mjs`, copied to `resources/ffmpeg` by `electron-builder.yml`, passed to the server as `GATHER_FFMPEG`).
       The packaged app uses only that path, never PATH. Without it pictures still sync and videos are reported as failed,
       with a notice in Settings.
  5. **Plan and copy protocol.** `GET /m/api/offline/plan` (session-protected, allowlisted) answers
     `{ epoch, seq, full, entries[], removed[], totals, budgetBytes, paused, etaSeconds, ffmpeg, imagePreset, videoPreset }`.
     `entries` are newest first with `state: "ready" | "pending" | "failed"` and exact bytes once ready. `epoch` changes
     when the PC restarts; a phone that sends `?since=<seq>&epoch=<epoch>` gets only what changed (the removed log keeps
     5,000 entries, beyond which it gets the whole plan). `GET`/`HEAD /m/api/offline/file` serves a ready copy with
     `Accept-Ranges`, an `ETag` of `"<v>-<preset>"` (`If-None-Match` → `304`), `200`/`206`/`416`, and `immutable`
     caching. A `pass` copy is the original streamed from the library. Other answers: `403` outside the selection,
     `202` + `Retry-After: 5` for a copy that is not ready (and the file goes to the front of its lane), `422` for a file
     the PC gave up on, `501` for a video when the PC has no ffmpeg.
  6. **The phone engine** (`src/lib/offline-sync.ts`, `OfflineSyncEngine`, started by `mobile-pwa.tsx` on every phone
     page except pairing and `/m/offline`). A main loop reads the index and the plan, then downloads the `ready` copies
     newest first within the plan's budget, two at a time, and asks the PC again every 25 copies and after each pass, so
     copies finished meanwhile are taken in the same sitting. A thumbnail loop works independently. What the phone holds is
     read from its own records (`copies` store in IndexedDB, version 2) and from Cache Storage, never from how far a
     previous run got, so any interruption resumes by itself. Waiting is always visible and never final: no connection
     (waits for `online`), PC out of reach (backoff 3 s → 60 s), PC busy or on battery, phone out of storage (retries
     every 5 min), or the feature switched off (checks every 5 min); `visibilitychange`, `online` and **Check now** wake
     it at once. A copy that failed is left alone for 30 s, 2 min, 10 min, then 30 min, and for the rest of the session
     after 5 tries; a changed plan entry gets a fresh start. **Pause sync** is remembered in `localStorage`.
  7. **Failures.** A still picture that the decoder rejects is recorded as failed at once, since the same bytes fail the same
     way; a video that ffmpeg cannot convert or times out on is retried after 10 min, 20 min, then given up on after 3 tries.
     Failures are kept 7 days in `.gather/offline-failed.json` (version 2; a version 1 file is ignored), keyed by file
     version and preset, so a changed file or quality is tried again. The plan shows them as `failed`, and the phone
     reports "n can't be converted".
  8. **Background download.** Where the browser has Background Fetch, the page hands the remaining ready copies to it when
     it is hidden (`gather-offline-*`, at most 300 per registration). `public/m/sw.js` stores the responses as they stream
     in and starts the next batch by itself while copies are ready; when the page comes back it adopts what the worker
     stored. If the downloads make no progress for 3 minutes while the page is in front, the page stops them and takes
     over. Clearing, forgetting, revoking or pausing aborts it.
- **Why:** Browse the library on Android when the PC is off or away from LAN/Tailscale without hosting anything outside the
  machine. The first version made copies only when a phone asked, paused its whole queue during every download, needed
  a hand-installed ffmpeg for videos and stopped after the first batch it could not finish; this one never waits to be
  asked, works through the whole plan whenever the PC is idle, and ships its own ffmpeg so a person who does not know what
  ffmpeg is can use it.
- **Supersedes in part:** Reverses the earlier `public/m/sw.js` rule that listings and media are never stored on the phone,
  and replaces the first version's derivative scheduler, encoder detection, preloader, `?prepare=1`, per-file `offline`
  fields in the index and the image/video options in `offline.json`.
- **Privacy & revocation:** Everything synced (account names, file names, thumbnails and copies) is stored unencrypted in the
  browser profile and is visible to whoever can unlock the phone; the PWA relies on the phone's lock screen. When the PC
  answers `401` to the index, plan, thumbnail or copy route, the phone wipes IndexedDB, `gather-m-offline-thumbs-v1`,
  `gather-m-offline-files-v2` and posts `CLEAR_CACHE` to the worker, and its engine stops for good.
  **Forget this phone** and **Clear offline data** wipe local storage at once; clearing leaves sync paused.
- **One origin:** Browser storage is partitioned per origin, so a LAN IP and a Tailscale IP act as separate apps. Pairing
  defaults to the Tailscale address (`kind: "tailnet"`) whenever one is present, while letting the user pick another.
- **Revisit if:** per-device offline account or quality policies are needed, a phone with no Background Fetch needs its
  downloads to survive the app being closed, or ffmpeg's licence (the bundled build is GPL) matters for distribution.

### ADR-14: The library is a gallery; folder layout is automatic

- **Decision:** The Run form, the phone's download form and Settings no longer offer a folder layout. A new run takes
  the layout of the account's latest real run, else what is on disk, else by type, resolved on the server. `Run again`
  and `Update` repeat the recorded layout. Files are never moved. Browsing ignores the layout: the desktop account page
  lists every media file of the account as one stream and sorts, filters and groups it there.
- **Gallery state:** favorites, "seen" marks and video resume points are plain JSON in `gallery.json` in the state
  folder (ADR-3), written only through desktop Server Actions. The desktop library pages also record each account's
  site there, because history is pruned and the site decides how a post is read from a file name. With it goes whose
  account the folder is (`source`: the site and the account's name there), saved before a run leaves the history, as
  updates ask that account again. `settleFolderSources` weighs the runs, that record and the archive (`lib/folder-source.ts`):
  the folder's first site wins, and a later run of another site in it changes nothing. Nothing is written
  into media folders or `archive.sqlite3`. Phones read it, and change favorites only as ADR-15 allows.
- **Two sites in one folder** can be split, from the PC or, through `POST /m/api/act` (`account.split`), from a phone with **Can
  delete and rename**; both show the plan of `account-split.ts` first. The folder keeps the site its account is on. The phone moves
  what it keeps of the files along (`splitKeep`, `KeepEngine.rekey`, `moveToFolder`), so nothing is fetched again.
- **Dates and posts come from names:** X, Instagram and TikTok ids carry the post time. Reading it from the name
  needs no change to any file; downloaded files often carry the server's time instead.
- **No library index database:** one account is viewed at a time, so the account page reads its folder tree on demand
  (names and stats; sizes of images come from the existing per-folder index). Library counts and covers are cached by
  directory modification times.
- **Why:** A layout is a storage detail. Asking for it at download time forced a decision about browsing before there
  was anything to browse.
- **Consequences:** The `Layout` types stay, because history, `Run again` and older accounts still carry them.
  `defaultLayout` stays in `settings.json` so existing files still load, but nothing reads it to choose a layout. The
  phone gallery shows an account as the same single stream.
- **Revisit if:** searching or sorting across all accounts is needed; that would justify an index.

### ADR-15: Opt-in favorites from paired phones

- **Decision:** A per-device `canFavorite` flag (off by default, in `.gather/devices.json`) lets a paired phone add and
  remove favorites. `GET /m/api/favorites` (session) answers whether it may; `POST /m/api/favorites`
  (`{ account, keys, on }`) is checked for same origin, a live session and the flag, caps the body at 256 KB, accepts
  only an existing library account, and writes through `apps/desktop/src/server/gallery-state.ts`. Phone pages only read
  `gallery.json` (`peekAccountMarks`, `readOnly` cards and favorites), so browsing from a phone changes nothing.
- **Why:** The phone is where the owner browses, and one list shared with the PC is the point of a favorite.
- **Supersedes in part:** ADR-11's read-only rule for this one route, and ADR-14's statement that the gateway exposes
  no gallery state.
- **Revisit if:** phones should keep favorites made while offline, or each phone needs its own list.

### ADR-18: A native phone app in React Native, beside the web one

- **Decision:** `apps/mobile/` is an Expo app (React Native, its own `package.json`). It talks to the gateway:
  `/m/api/pair`, `access`, `offline/*`, `favorites`, `downloads` (with `hint` and `stop`), `history`, `settings`,
  `account`, `act`, and `/api/media` for originals. It began as a port of the web phone gallery, which has since been
  removed. It still runs in Expo Go, without its two native modules: `modules/liquid-glass` (ADR-19) and
  `modules/system` (the share sheet, Battery Saver and reading file names fast).
- **Why:** The gallery should scroll and zoom like the phone's own. In a browser, thousands of thumbnails, pinch zoom
  and swipe gestures compete with the page; natively the list recycles its cells, images come from a disk cache, and
  gestures run on the UI thread.
- **Transport:** HTTPS, with the PC's certificate pinned. The pairing code is `https://<ip>:<port>/m/pair#<token>.<pin>`;
  the pin is SHA-256 of the public key of the PC's own root (`tls.ts`, `spkiPin`). Android trusts no such root, so
  `PcTrust` (`modules/system`) puts a security provider in front of Android's trust manager factory: a chain Android
  refuses is accepted only when its leaf was signed by a pinned root. The host name is still checked against the leaf.
  `modules/system/android/consumer-rules.pro` keeps the factory from R8: without it the release build (1.2.0 to 1.2.8)
  silently fell back to Android's own trust, and no phone could pair. A fast or debug build does not show this.
  The session token is a cookie, read from `Set-Cookie`, kept in the phone's secure storage and sent as a header on every
  request, images and video included.
- **Phones paired before that** used plain HTTP and keep working over it, without Google Drive access, until **Pair
  again** (phone: Settings → Connection) moves them over with everything they saved. A phone paired over HTTPS is refused
  over plain HTTP. A session unused for 90 days ends.
- **The root** is in `mobile-ca.json` and is what every paired phone trusts: a new one means pairing every phone again,
  so it is replaced only when it is missing, damaged, about to expire or of an older version (`CA_VERSION`). It may only
  sign for private, Tailscale and link-local addresses and `localhost`.
- **Listing:** the library index, kept as a file on the phone and updated with `since`.
  A reachability check with a 3 s limit comes first, because a PC that is off never refuses a connection.
- **Connections:** requests, pictures and transfers share one pool with pings (`PcConnections.kt`), so a connection that died with a sleep or a
  change of network ends within seconds. `reachPc` lets go of it and looks again before it says that the PC is away.
- **Offline:** the same plan the web version follows (ADR-13), collected only while the app is open (both replaced since: ADR-40, ADR-41). What the phone
  holds is read from file names on disk (`<key>.<preset>.<bytes>`), so there is no database to fall out of step.
- **Delete:** requests are split by size as well as count, because `/m/api/act` refuses a body over 16 KB.
- **History and settings:** JSON routes (`/m/api/history`, `/m/api/history/<id>`, `/m/api/settings`,
  `/m/api/account`) return them, so the app needs a PC release that has these.
- **Shared code:** post grouping, sorting and types are imported from `@grabberx/shared` (`packages/shared`), which
  both apps depend on as an npm workspace. It must stay free of DOM and Node APIs.
- **Consequences:** "Last opened" and "Most viewed" are remembered on the phone, since the index does
  not carry the PC's. Anything new the app needs from the PC has to work with installed versions or wait for a release.
- **Since:** the app ships as an APK (ADR-22). `app.json` still allows cleartext traffic, for phones that have not been
  paired again yet.
- **Revisit if:** no phone paired over plain HTTP is left, so that path and cleartext traffic can go.

### ADR-19: Two looks in the phone app, with our own glass

- **Context:** the user wants a choice between the current look and Apple's Liquid Glass, including its navigation,
  looking and set up like the PC's (ADR-20). Android is the target. A first version used `expo-blur` with a tint, which
  did not bend anything and was slow. A second used `@onlymoein/liquidglass-native`, which drew milky circles, recorded
  every screen on every frame (in Classic too) and listened to the gyroscope.
- **Decision:** the choice is a phone preference in its own file, read before the first frame. The differences live in
  `apps/mobile/src/ui` and the tab layout. The material is a local Expo module, `apps/mobile/modules/liquid-glass`: the PC's
  fragment shader ported to AGSL `RuntimeShader`s, with the PC's settings and their math. The tab bar and slider are
  our own, in Reanimated.
- **Two shaders, one for each glass type:** Hybrid (`HybridGlassShader.kt`, with its tone, frost and edge from `GlassFace.kt`) and Liquid
  (`DesktopGlassShader.kt`), which share the shapes, the melting and the lens (`GlassShapes.kt`). One shader for both would make each piece pay for the
  other's work. The held lens is the same glass in both types, as in the kit. The page behind a piece is painted and blurred once. The PC's
  Hybrid also gives its rim colour from further away and lets a tenth of the sharp page through a menu's frost; the phone leaves both out, because each painted the page
  again in every frame, and the sharp page made a menu look unblurred. The blur is Android's own Gaussian; the PC takes samples, whose noise is the one
  difference that is left (up to about 2 of 255 on average at rest, measured piece by piece in light and dark).
- **The light of a tilted phone** (`TiltLight.kt`) stands in for the PC's pointer, at the user's wish. It is the only sensor in the app, and what keeps it
  cheap must stay: it is on only while glass that shows it is on the screen, and off with **Light follows tilt** off, reduced motion, high contrast
  text and in Battery Saver; a hand's shake moves nothing (`TILT_DEAD`); it tells the glass only when the light has really changed; and
  such a change only sets the shader's values again, with nothing painted or blurred anew (`LensLayers.relight`). Held still, the glass is the PC's to the last bit.
  How much of it lies on a piece's face besides its rim is `SHEEN` in `core/glass-settings.ts`. The knobs of switches and sliders have none and don't listen.
- **Rules:** Android glass cannot see behind itself, so it shows only what an active `Backdrop` drawn before it holds,
  and never one it is inside. A backdrop records only while it is active and some glass is looking at it. Don't nest
  active backdrops around a screen: floating glass (tab bar, menus, sheets, drawn by `PortalHost` in the app's own
  window) finds the screen's backdrop in the module's registry. `Screen` wraps its content in a backdrop in both looks,
  so switching keeps screens mounted and scrolled where they were. Glass redraws only when what is behind it changes,
  it moves, or its own look changes; add nothing that invalidates it on a timer, or on a sensor but the tilt light above. A lens on a page
  is told the color under it as `ground`: it then looks at no backdrop.
- **What keeps it cheap:** (1) `LensLayers` clips to a layer's own size before drawing it. Android keeps a finished layer only
  while the clip seen from it stays the same, so without that clip glass that scrolls is shaded again every frame. (2) Glass
  covered by its own color (`GlassLens.opaque`, a tab's lens at rest) looks at nothing. (3) A `Backdrop` that scrolls with the
  page, such as a switch's track, is `local`: otherwise all glass searches for its backdrop again on every frame. (4) Panels take
  the shader's short way (`GlassLens.plain`). A change to the shader for speed must draw the same pixels: compare the two.
  (5) Glass over a page takes only the strip behind it (`PageBands`). Android walks every view of a picture again for each
  place that draws it, in every frame, so the whole page under eight pieces of glass took 5 ms of an 8 ms frame on a full
  grid. Never draw the whole page into a piece of glass. (6) In a control that follows a finger, animate `transform` or
  `opacity`, not `width` or `left`: those go through a layout that waits while React works.
- **Consequences:** the app has native code, so the glass is real only in a built app. The bend needs Android 13;
  Android 12 blurs without it. A change to the optics in `engine.ts` doesn't reach the phone by itself: it is ported by hand
  (`HybridGlassShader.kt`, `DesktopGlassShader.kt`, `GlassLens.kt`, `GlassFace.kt`), then compared with the PC. Each new screen uses `Screen` and pads its list by
  `useTopSpace()`.

### ADR-20: The desktop's Liquid Glass look is a component kit

- **Context:** the user wants the same choice on the desktop as on the phone (ADR-19), with Classic staying exactly as
  it was. A first version imitated the glass in CSS; with Windows' Transparency effects off it showed no glass at all.
- **Decision:** the glass is Liquid Glass UI (bilalgursen), installed with the shadcn CLI into
  `apps/desktop/src/components/liquid-glass` and used through `components/ui/glass.tsx`. Those files are upstream's, except for a
  frame cap that can keep to 60 fps on any screen (off unless asked for) and five smaller changes (listed in `AGENTS.md`) that have to be kept when the kit is updated. Each shared
  control (`Button`, `Segmented`, `Select`, `Switch`, `Alert`, `Sheet`, `SearchField`) draws its kit version when
  `useGlass()` is true. Panels are plain. A control is glass only in a bar that floats or lies over a picture (`GlassBar`) and over media; on a page or in a dialog
  the app draws the kit's shape itself, painted (`PaintedButton`, `PaintedField`, `Select`), because glass with nothing behind it reads as a smudge and takes attention from what floats; `apps/desktop/src/app/glass.css` only places and rounds them. Dialogs are the
  kit's as well (`PaneDialog`): its edge, buttons and motion on solid ground, as the page showed through the words of a clear pane. A part inside
  scrolls, because the pane itself never does.
- **First paint:** the look is in `localStorage`, which the server cannot read, so it is copied to a cookie
  (`gather-look`) and the root layout passes it to `LookProvider`.
- **Around the kit** (it paints a copy of the page behind each piece of glass): the viewer is portaled to `<body>`,
  asks its glass to look again when the picture changes, and switches off the kit's merging of nearby glass
  (`COHESION`) so buttons on the page underneath don't melt into its own.
- **The user's glass settings** (`lib/glass-settings.ts`): most of them are props on only a few of the kit's
  components, but every piece of glass registers with the kit's one engine. `components/glass-tuning.tsx` wraps the
  engine's `add` and changes each piece's frame just before it is drawn; the merge, stretch and tint settings use the
  kit's `COHESION`, `PULL` and `--glass-tint`. This leans on the engine's internals, so check it after updating the
  kit. Since 4.0 the kit's default glass is `hybrid`: it blurs what is behind it and has a tone of its own, which the kit lets nobody change.
  The app follows that default, with the kit's presets as its standard, and `tuneFace` makes the settings reach it. `liquid`, the
  glass from before, stays as a choice (**Glass type**), because it is a different look and not a setting of the other. Each type has the settings its
  glass has: Hybrid frost and edge width, as shares of the kit's; Liquid added blur and the shape of the bend. Choices saved before this
  become Hybrid in the same style. The phone has both types too, in a port of its own (ADR-19).
- **Shader programs:** since 4.0 the kit compiles a program per kind of glass, and last of all two with every part, as a stand-in for glass
  nobody announced. On Windows, Direct3D takes more than half a minute for the one with a face, and the next page can't draw until it is done. So
  these two are never made, and a dialog's program is made apart from the page's. With an empty shader cache, on an RTX 4060, the Library's first glass
  went from 7.5 s to 4.2 s and the next page's from 24.6 s to 0.2 s. Glass nobody announced waits for its own, small program.
- **Without a graphics card** (Remote Desktop, a virtual machine, hardware acceleration off, CI) the browser runs the shader on the processor.
  Hybrid's took it about 20 s, in which the Library stood still. The kit's plain CSS look is used there instead (`lib/software-gl.ts`), as it is where
  there is no WebGL2: 0.3 s. The driver's name tells: Chromium ignores `failIfMajorPerformanceCaveat` for SwiftShader. The Glass settings change
  little there.
- **Build:** the kit is not written for `noUncheckedIndexedAccess`. `npm run typecheck` runs `scripts/typecheck.mjs`,
  which ignores errors inside the kit's folder only, `next build` reads `apps/desktop/tsconfig.build.json`, and lint skips the
  folder.
- **Consequences:** two renderings of each shared control. It needs WebGL2. Its behaviour comes from `@ui-sdk/core` and
  `@ui-sdk/react`, which are in beta and pinned by the lockfile. The choice is per browser, like the theme.
- **Revisit if:** Classic is retired. A third look came with ADR-34 and fits the same way.

### ADR-22: The phone app updates from GitHub Releases through Obtainium

- **Context:** a new APK had to be copied from the PC to the phone by hand.
- **Decision:** CI attaches `grabberX.apk` to the release it already makes, and
  [Obtainium](https://github.com/ImranR98/Obtainium) on the phone installs it from there. The app has no updater of its
  own. The version is the root `package.json` version, and `versionCode` is computed from it (`apps/mobile/app.config.js`).
- **Signing:** the Android template's debug key stays, because the app already on the phone is signed with it and
  Android installs an update only if the key matches. CI fails if the key ever differs.
- **Consequences:** the key is public, so the signature proves nothing about who built an APK; trust rests on
  downloading from this repository's releases. The phone app gets a new version with every desktop release, changed or
  not.
- **Revisit if:** the app is handed to other people or goes to a store. A private key then means uninstalling once,
  which deletes the pairing and offline copies.

## 9. Build order (each step ends with something that works)

1. **Scaffold at the root:** `npx create-next-app@latest . --ts --tailwind --app --src-dir
   --no-eslint --import-alias "@/*"` (it will ask about the non-empty folder). Update `.gitignore`
   re-includes and `tsconfig.include`. Check that `next dev` stays idle on CPU.
2. **Parser smoke test (no UI):** run a 2-file `gallery-dl --range 1-2` for one known account and
   save the raw stdout/stderr to `src/lib/__fixtures__/`. Write `parseLine` against the real lines,
   including one `#` skip run and one forced error (a bad handle).
3. **`command.ts` + `sites.ts` (X only).** Snapshot-test the argv for each preset against the
   commands in AGENTS.md: they must match flag for flag.
4. **Runner + RunQueue + Store**, driven from a throwaway script. Test Stop with `taskkill /T`
   and confirm in Task Manager that no `gallery-dl.exe` is left over.
5. **SSE route + RunPanel.**
6. **RunForm** with the live CommandPreview, then Preview files (`--simulate`), then Download.
7. **Library** (stream sizes with Suspense), then **History**, then **Settings**.
8. **Beta sites:** for each, smoke-test with `--range 1-2`, then drop the beta flag.
9. Update AGENTS.md: it becomes a code repo, with new run commands and folder rules.

## 10. Testing

What must always hold is written as rules, and `docs/INVARIANTS.md` lists them: which are proved, which are tried on every short history, and
which on many made-up inputs, with the bug each one would have caught.

| Layer | How |
|---|---|
| Logic of `packages/shared`, `apps/desktop/src/lib` and `apps/mobile/src/core` | Rules for every input (`*.property.test.ts`), and examples for what a rule can't say: real gallery-dl output, exact words, clock changes |
| Things that go on for long: the queue, updates of an account, what a phone keeps | A model that plays any order of events and says after each what must be true |
| The queue and the arithmetic | Proofs: `scripts/proofs/queue.py` goes through every state of a small queue, `scripts/proofs/arithmetic.py` asks an SMT solver |
| Server | Temporary folders, the real gallery-dl against a small site of its own, a stand-in for Google Drive |
| Pages | Playwright in a real browser (`apps/desktop/e2e`), in all three looks |
| The phone's native code | Kotlin tests of the Drive format, `check-apk.mjs` for the release build, and a real phone |

## 11. What to revisit as it grows

- **Scheduled updates** ("update all accounts nightly"): add a Windows Task Scheduler entry that
  calls a small endpoint or CLI script. Don't add a cron library to the app.
- **Thumbnails in Library:** needs a resize step (sharp) and a cache folder. Left out of v1 to
  keep it lean.
- **Post-processing** (zip, exec hooks): gallery-dl supports it. Expose it only if a real use comes up.
- **Concurrency > 1** works only if 429 rates stay low. Measure before raising the default.

### ADR-16: Phone actions behind per-device switches

- **Decision:** A phone does what the desktop does, except pairing and phone sharing, through one allowlisted route,
  `POST /m/api/act` (`phoneActionSchema` in `packages/shared/src/lib/mobile-actions.ts`). Each action names the per-device switch it needs
  in `PHONE_ACTION_PERMISSION`. `GET /m/api/access` returns the phone's switches so its screens offer only what will work.
  Switches live in `.gather/devices.json` beside `canDownload` and `canFavorite`, all off by default. The first new one is
  `canManageRuns` ("Can manage runs and history"): stop or cancel any run, clear the queue, delete runs and clear
  History. Run again and Retry failed start runs, so they need `canDownload`. A phone with only `canDownload` still stops
  its own phone-started runs.
- **How:** The gateway checks same-origin and the session; the hook checks JSON, the schema, and the switch, then calls
  the same server functions the desktop actions use (`apps/desktop/src/server/run-commands.ts`, `RunQueue`, `store`). It never calls
  a Server Action, because `revalidatePath` needs a Next request and the gateway answers outside one. `/m/history` and
  `/m/history/[id]` are read-only server pages; settings shown there go through `maskSecrets`.
- **Files and accounts:** `canManageFiles` ("Can delete and rename") covers `files.delete`, `account.rename` and `account.delete`. A phone
  delete sends the files to the Recycle Bin, as the desktop does, but from the server: `apps/desktop/src/server/recycle.ts` runs
  `powershell.exe` with a fixed script that calls `Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile(…,
  SendToRecycleBin)` and reads the paths as base64 JSON on stdin, so no path ever reaches a command line. The Electron
  shell's `shell.trashItem` is not reachable from the gateway. Each path is resolved inside the account first
  (`statMediaFile`), and a file counts as deleted only once it is gone. Checking an account or all accounts for new files
  starts runs, so it needs `canDownload`.
- **Settings:** `canChangeSettings` covers `settings.save`, `offline.save` and `account.pause`. `phoneSettingsPatchSchema`
  allows only `cookies`, `defaultMedia`, `historyRetention`, `concurrency` and `schedule`; the values go through the
  desktop's own settings schema. `galleryDlPath` and `mediaRoot` pick a program and a folder on the PC, so a phone can
  never set them, even with the switch on; `defaultLayout` and `closeToTray` belong to the desktop window.
- **Files of the phone's own:** `canAddFiles` ("Can add folders and files") covers `own.create`, `own.discard`, `own.drop` and `POST /m/api/own/file` (ADR-45).
  It is a switch of its own because it fills the PC's drive and deletes nothing.
- **Folder names:** an account folder named like a phone page opens at `/m?account=<name>` (`albumHref` in
  `src/lib/phone-routes.ts`), so `/m/history` and the other phone pages no longer hide an account.

### ADR-17: Checking for updates runs gallery-dl against a copy of the archive

- **Context:** the app could only learn whether an account had new posts by downloading them.
- **Decision:** run the exact update command with `--no-download`, which prints held files with `# ` and new ones
  without. Because it also writes new files into the download archive, it gets a temporary copy that is deleted
  afterwards. One account at a time; a rate-limited site is not asked again in that pass; a failed check is
  "not checked", never "up to date". Results live in memory, and on disk only while a check is under way. Since
  ADR-29 a limited site is waited for, not skipped.
- **Rejected:** `--simulate` (prints every file the same way) and reading post ids with `-j` (the archive key format
  differs per site, so the comparison would be a second implementation of gallery-dl's own).

### ADR-21: Experimental Google Drive sync via Drive v3 REST API and Desktop OAuth + PKCE (`drive.file`)

- **Context:** Users want to back up chosen accounts to their own Google Drive and still browse and play Drive-only
  files (thumbnails, full photos, and seekable video) on this PC without manually downloading them first.
- **Decision:** Integrate directly with Google Drive API v3 over standard `fetch` (zero extra runtime dependencies)
  using a user-supplied Google Cloud Desktop OAuth 2.0 client with PKCE (S256), a loopback redirect server on
  `127.0.0.1:0`, and the narrow `https://www.googleapis.com/auth/drive.file` scope. The feature is **experimental** and
  **off by default** (`GATHER_HOME/drive.json`, `enabled: false`): while off, no engine starts, no catalog merges, and
  no network calls happen.
- **Why Drive v3 + PKCE instead of `rclone`:**
  1. **No extra binary to ship, configure, or parse.** grabberX already ships as a self-contained Electron/Next app;
     wrapping `rclone` would add another executable to download, version, pin, and spawn for every range read or
     metadata query.
  2. **First-class HTTP Range streaming & chunk caching.** Serving Drive-only videos through `/api/media` streams
     206 byte-range requests (including open-ended `Range: bytes=0-`) and large 200 downloads progressively from an
     aligned 2 MB disk chunk cache (`GATHER_HOME/drive-cache/`), fetching only the first needed chunk before sending
     headers and pulling subsequent chunks on demand in constant memory without waiting for a full download or
     maintaining a FUSE/WinFsp mount.
  3. **Narrowest possible scope (`drive.file`).** grabberX can only see folders and files it created inside its own
     top-level `grabberX` folder — never unrelated documents on the user's Drive.
- **State & credentials:** Settings live in `GATHER_HOME/drive.json`, OAuth client credentials and tokens live in
  `GATHER_HOME/drive-auth.json` (never sent to the browser or logged; `getDriveAuthPublic()` exposes only connection
  status, email, and a truncated client ID preview), encryption keys in `GATHER_HOME/drive-key.json`. Neither leaves the
  PC, except sealed to a phone the user allowed (ADR-37). The remote
  file index is in `GATHER_HOME/drive-index.json`, unfinished resumable sessions are in `GATHER_HOME/drive-uploads.json`, and
  the LRU cache in `GATHER_HOME/drive-cache/{files,chunks,thumbs}` capped by `cacheLimitMB`. The cache holds files
  decrypted: they sit beside an unencrypted library, and decrypting once keeps replays and seeks free.
- **Client-side encryption** (`apps/desktop/src/server/drive/{crypto,keys,sealed}.ts`), on by default (`drive.json`, `encrypt`). The
  aim is that Google, or anyone who gets into the Drive account, learns neither contents nor names, and can't change a
  file unnoticed. It does not protect this PC, where the library is plain anyway.
  - **Format:** `header (64 B) | sealed thumbnail | blocks`. The header is `GBXE`, version, block size, thumbnail
    length, plaintext size, key id and a random 32-byte salt. Each block is 64 KiB of the file under AES-256-GCM with a
    key derived from the master key and the salt (HKDF-SHA256) and the block's index as nonce, so a byte range maps by
    arithmetic to a byte range on Drive. The header is the additional data of every block: a changed size, a moved,
    missing or borrowed block and a changed byte all fail to open, and nothing unauthenticated is ever served. 16 bytes
    per block is 0.02 % overhead.
  - **Latency:** a 2 MB cache chunk is exactly 32 blocks, so a seek is still one ranged request. The salt and sizes come
    with the folder listing and are kept in `drive-index.json`, so no header is fetched first.
  - **Thumbnails:** Google can't draw a preview of an encrypted file, so the PC makes a 480 px WebP at upload (the
    grid's thumbnail, or the ffmpeg poster for a video) and seals it right after the header. A Drive-only tile is one
    small ranged request. A separate thumbnail file was rejected: twice the uploads and listing, and orphans to manage.
    A video ffmpeg can't read has no preview.
  - **Names and metadata:** the Drive name is random (`<hex>.gbx`, `gbx-<hex>` for folders) and the type generic. Path,
    size, modified time, picture size, duration and account name are a sealed record in `appProperties`. An encrypted
    account folder is flat, so year and `Image`/`Video` folders don't show either. Still visible to Google: the number
    of files per folder, their sizes and when they were uploaded.
  - **Keys:** a random 256-bit key, made on the PC when the user asks and shown as a recovery key (14 groups of 4,
    Crockford base32 with a checksum). No passphrase: it would be weaker, and would need its salt stored somewhere a
    second PC could read. Keys are only ever added; entering one from another PC makes it the key for new uploads while
    the earlier ones keep opening their files. A damaged key file is never rewritten.
  - **Until there is a key,** nothing is uploaded: never a plain copy instead. Turning **Encrypt uploads** off uploads
    plain copies as before. Only the PC can change it, create, enter or show a key. One gateway route
    carries keys, to a phone that may read Drive by itself (ADR-37).
  - **Plain copies already on Drive** keep their folder and are read as before, told apart from encrypted ones by the
    `gbx` property. They count as backed up, so turning encryption on uploads nothing twice and leaves them as they are.
  - **Resume:** a saved upload session also keeps the salt and the sealed thumbnail, so a resumed upload sends the same
    bytes. A new session gets a new salt.
  - **Without the key** a folder can't even be named: the status says another key is needed, and its files are not
    listed. A new key would upload the local files again under it (additive, so only space is lost).
- **Uploads side by side:** most files are small photos, where the time goes into waiting for answers, not into bytes.
  - A file of up to 5 MB (Google's limit for it) goes up in one request, `uploadType=multipart`, instead of opening a
    session and then sending. Larger ones keep the resumable session, in 8 MB chunks.
  - `uploadConcurrency` in `drive.json` (1 to 32, 4 unless changed; **Uploads at once**) files are sent at the same time,
    of which at most two larger than 5 MB. The small ones on their way hold 96 MB together at most, and three previews of
    videos are made at once. Files in one account only: accounts still take turns.
  - Why 32: Google publishes no limit on uploads at once, but 325,000 quota units a minute for one user of a project, and a new
    file costs 50 (<https://developers.google.com/workspace/drive/api/guides/limits>, read December 2026). That is about 108 files a
    second. At a second each, 32 at once use a third of it and 128 would pass it. Google may refuse sooner, and its terms forbid getting
    around a limit, so grabberX waits and slows down when told to.
  - After "too many requests" the next pass sends half as many at once (never under 4 because of it), and each pass that
    goes well doubles that again.
  - A subfolder's id is kept as a promise, so two files that need the same new folder never create it twice.
  - What ends a pass (below), a starting download, or turning sync off cancels every upload under way. A large one
    continues from its session next time. A small one whose answer was lost is found by the next listing.
  - **Pause** (`paused`) goes the same way. The pass after it still lists Drive, so Drive-only files stay current, and sends nothing.
  - The index is written whole each time, so changes that arrive during a write share the next one.
- **Failures:** an upload over 8 MB saves its session URI and, after an interruption or a restart, asks Google how
  far it got and continues there (same size, modified time and Drive folder; Google keeps a session for a week). A
  file Drive refuses is skipped, reported (`2 files couldn't be uploaded`) and tried last next pass; five failures in
  a row end the pass, because that means Drive is in trouble. Sign-in, rate limit, offline and a full Drive
  (`storageQuotaExceeded`, rechecked hourly) stop the pass at once.
- **Safety invariants:**
  1. **A copy goes only when no device needs it.** The engine never deletes local files. Deleting a file in the app (desktop or phone), also one
     that is only on Drive, hides it here and queues it in `removals` of `drive-index.json`. A sync pass
     (`server/drive/removals.ts`) moves the copy to Drive's trash, where Google keeps it for 30 days, once all of this holds: two minutes have
     passed (Undo), the file is still gone from the PC, and every paired phone that may download has said it has no file of its own
     (`drive.removals` on `/m/api/act`). A phone that has not answered holds the copy back. What a phone only keeps to open offline does not
     count. Files removed outside the app still appear as Drive-only, and can be deleted there. Deletes from before this rule stay on Drive. Renaming a synced local folder moves its `drive.json` selection, catalog entries, and hidden
     paths and schedules a metadata-only `PATCH` rename of the remote Drive folder on the next sync pass.
     Drive-only accounts (`LibraryEntry.remote === true`) are skipped by scheduled updates, "Update all", update checks,
     the offline phone index, and the thumbnail warmer.
  2. **`archive.sqlite3` is untouchable.** `isDriveSyncableFile` (`packages/shared/src/lib/drive.ts`) and `uploadDriveFile` hard-refuse
     `archive.sqlite3`, SQLite journals (`-wal`/`-shm`), `.part` files, dotfiles, and all non-media files.
  3. **Low impact on downloads and UI.** Uploads are limited in number (above), skip files already present on Drive by
     `(path, size)`, pause automatically while `RunQueue` has an active `gallery-dl` download, back off on offline /
     `429 Retry-After`, and surface `expired` when refresh returns `invalid_grant`.
  4. **Credentials leave the PC one way only:** sealed, through `POST /m/api/drive/access`, to a phone whose **Can view
     Google Drive away from the PC** is on (ADR-37). For every other phone nothing changed: `GET /m/api/settings` carries a `drive` summary
     (on or off, signed-in email, status text, account rows, cache) and `POST /m/api/act` takes `drive.save`,
     `drive.sync` and `drive.clearCache`, all behind "Can change settings". Those carry no client ID, secret, token or
     sign-in link, and signing in and out happen only on the PC, because Google redirects the sign-in to
     `127.0.0.1` there.
- **Testability:** `GATHER_DRIVE_API_BASE`, `GATHER_DRIVE_AUTH_BASE`, and `GATHER_DRIVE_TOKEN_URL` allow automated
  integration tests (`apps/desktop/src/server/drive/drive.test.ts`, `encrypted.test.ts`) to run the full PKCE loopback flow,
  resumable uploads, catalog discovery, WebP thumbnail caching, and multi-chunk 206 video Range seeking against a local
  fake Drive HTTP server (`apps/desktop/src/test/fake-drive.ts`). `crypto.test.ts` covers the file format on its own.
- **Revisit if:** grabberX ever publishes a verified Google OAuth app so users no longer need to create their own
  Desktop client ID, or if multi-PC conflict resolution is needed.

### ADR-23: Smooth motion is open-svpflow, run as the video plays

- **Context:** the user wants frame interpolation on the PC and the phone, with every open-svpflow method and setting,
  and without preparing interpolated files first.
- **Decision:** [open-svpflow](https://github.com/Z1xus/open-svpflow) at a pinned commit (`scripts/svpflow/build.mjs`,
  which also adds NVIDIA Optical Flow to its C API and builds it for Android) with a small Rust driver
  (`scripts/svpflow/smooth`). Both apps turn the settings into the library's parameters through
  `packages/shared/src/lib/interpolation.ts`.
  - **PC:** `GET /api/smooth` starts `grabberx-smooth`, which runs ffmpeg to decode and a second ffmpeg to encode
    (H.264, on the graphics card when it can) with pipes of its own, and streams that one's fragmented MP4, which the
    player feeds to its `<video>` through Media Source Extensions. A seek outside what has arrived starts a new
    stream. At most three run (the one playing, the one replacing it, and one closing).
    - Raw frames never pass through the server. They run to gigabytes a second, and piping them through Node held
      1080p to 1.7 times real time and kept the server's one thread busy.
    - Fragments are a quarter of a second and the bitrate is capped (30 Mbit/s at 1080p, scaled up in slow motion): a
      player waits for a whole fragment, and grain at a fixed quality overflows the browser's video buffer.
  - **Phone:** a Media3 effect (`apps/mobile/modules/smooth-motion`) reads each decoded frame back, hands it to the library
    and draws the frames it returns. It is attached to expo-video's player as the player is made, so expo-video is not
    patched; switching it on or off, changing the method, or settling on another playback speed makes a new player.
- **Keeping up (phone):** only the video on screen has an engine; the players loaded ahead pass frames through. A shader
  converts each frame to 4:2:0 before it is read back, output waits a few source frames so four workers have work at
  once, and a frame that is still not ready is skipped instead of waited for, so the video never plays slower than
  without smooth motion. The motion search runs at half size unless switched off. When frames keep missing, the next
  engine is opened beside the video with lighter settings; after that half the frames are made, and at last the video
  plays as it is. The lighter level is remembered for five minutes.
- **Before frames come late (phone):** one `ThermalGovernor` for each player, the same for every engine, looks once a source frame at the phone's heat and at the share of
  the time until the next source frame that smoothing takes, averaged: the graphics card's own clock for LSFG, the time its thread works for RIFE, the workers' time for open-svpflow.
  - Down: at a thermal status of moderate, or when Android expects to slow the phone down within 10 seconds, to the middle level; at severe to the lightest; one level a second. At
    critical the video plays as it is. Also when less than 5% of the time is left over, and, on a phone that doesn't say how hot it is, when the same work takes a quarter longer than before.
  - Up: one level at a time, after 5 seconds of a cool phone with room for it. A step up that doesn't last 10 seconds doubles that wait, up to a minute. A level where frames came late is left alone for one minute, then two, up to five.
  - `Pacing` still judges the frames that did come late. A file being made (`offline`) has no governor: it is made at the settings asked for.
  - The heat is asked for on a thread of its own, once a second for all players: Android answers a forecast no more often. Tried with made-up phones only (`ThermalGovernorTest`), not on a hot one yet.
- **Playback speed (`matchSpeed`, on by default):** when open-svpflow (block search or NVIDIA Optical Flow) runs, the
  frame rate in video time scales as `target / speed` (capped at 600 fps on the PC, and on the phone at its **Slow
  motion limit**, 480 unless changed) so slow motion stays smooth on screen and sped-up playback skips unneeded work.
  Speed changes are debounced (~400 ms); on the PC, the current smoothed stream keeps playing until its replacement is
  ready. LSFG and RIFE do the same.
- **Memory in slow motion (phone):** at 480 a 30 fps video at 0.25× has 15 new frames to each of its own. open-svpflow
  holds each in the app's heap (about 3 MB at 1080p), so it holds back fewer source frames as playback slows, within a
  third of the heap. LSFG's frames are shared pictures on the graphics card (about 8 MB), so it asks for as many places
  as twice the frames made of one source frame, 16 to 42, and makes no more than 20 of one.
- **Size limit:** a video larger than the limit (1080p unless changed, `workingSize` in `packages/shared/src/lib/interpolation.ts`)
  is scaled down before smoothing, on both apps. On the PC measured (RTX 4060 Laptop, 4K at 120 fps) the full size
  ran at 0.55 times real time, 1080p at 2.
- **Screen rate (PC):** the `screen` frame rate makes as many frames as the screen the window is on refreshes. The
  shell reads it (`screen.getDisplayMatching`) and tells the page when the window reaches a screen with another rate,
  which starts a new stream; a browser without the shell times its own drawing. Chromium draws on one clock for all
  screens (measured: about 164 fps on a 144 Hz screen beside a 165 Hz main one), so the other screen is not perfectly
  even. At 165 fps the PC above ran 1080p at 2.1 times real time and 1440p at 1.3.
- **Reading ahead (phone):** open-svpflow draws frames ahead of the one asked for. A player that has only part of the
  source must bound that with `osvp_clip_set_end`, or the frames drawn ahead use whatever source frame is newest and
  are kept: nearly every frame came out wrong. The PC's source blocks until the frame is decoded, so it needs none.
- **Why not a shader written for the player** (WebGPU on the PC, a port in GLES on the phone): neither runs
  open-svpflow, so neither could offer its methods or settings.
- **Tagged pointers (phone):** the motion search passes its header's address to the drawing stage as a signed number.
  Android tags heap addresses in the top byte, so it is negative there, and upstream refused it: no engine ever started
  on a phone (`invalid vectors stream`). `build.mjs` patches that check out.
- **Fallbacks:** without the build, the PC offers nothing (`501`). A phone without OpenCL draws on the processor, and
  anything that fails or HDR video plays as it is, with the reason only in the phone's log (`GrabberxSmooth`).
- **Consequences:** building the installer or the APK needs Rust, and the APK the Android NDK. The phone side has no
  automated tests and is proven only on a device. The gateway does not serve `/api/smooth`: a phone does its own.
- **Revisit if:** open-svpflow moves (the patches fail loudly), or phones struggle: the read-back to memory is the
  first cost to remove.

### ADR-24: Smoothed videos are kept (RIFE and EMA-VFI retired December 2026)

- **Context:** a video watched twice should not be smoothed twice.
- **Saved copies** (`apps/desktop/src/server/smooth/cache.ts`): a finished MP4 with sound in `smooth-cache/` in the state folder,
  one per video version, settings and frame rate, with a JSON file beside it. `smooth-cache.json` holds the limits: 1 GB
  and 7 days since last watched unless changed (0 days means no time limit). Past the limit the longest unwatched goes;
  the one watched last stays even if it alone is over, or it could never be played. A copy of a deleted video goes too.
  With the `screen` frame rate a copy with more frames than asked for serves. Downloading a copy makes an ordinary file
  that no limit touches.
  - open-svpflow's live stream is written to the cache as it is read, then given an index. A stream left after 5 s is
    made again in the background once nothing plays. Streams made for a playback speed other than 1× are not kept by
    default (`keepSpeeds: false` in `smooth-cache.json`).
- **The first RIFE and EMA-VFI are gone.** The RIFE of ADR-57 is another program with another name in the settings (`rife4`). These two processed a whole video before it played, for minutes to hours, needed an NVIDIA card and a 5.6 GB
  download, and LSFG gives a better picture while the video plays. What is left of them: settings saved with either read as
  open-svpflow; `phoneSmoothSchema` still takes `rife` and `ema` from an older phone app and answers with the block search
  (`ai: null` in `/m/api/smooth/info`, and `/m/api/smooth/make` still answers); copies made with them stay in the cache, play and
  can be deleted; and `retired-engine.ts` frees the engine's own folder (`ai/` in the state folder) once.
- **Phone:** lists the copies and jobs (`GET /m/api/smooth`, session only), plays a finished one over the network
  (`GET /m/api/smooth/file`, in byte ranges, with an `ETag` of its size and time so a copy made again under the same key
  is told apart), and with **Can change settings** stops and deletes them (`smooth.stop`, `smooth.delete`,
  `smooth.clear` on `/m/api/act`).
- **For a phone:** with **Made on: Your PC** the phone plays what the PC makes. It names the algorithm (block search,
  NVIDIA optical flow, LSFG, RIFE), the frame rate and speed matching, capped at its screen and at its slow motion
  limit (`limit`, in frames a second of video; 240 from a phone app that sends none); the rest is the PC's Motion
  settings, so the two share copies. `GET /m/api/smooth/info` says what to play: a
  saved copy, else a stream (`/m/api/smooth/stream`). A stream is the PC player's fragmented MP4, so the phone cannot move
  in it or learn its length: every seek asks for a new one from there, and the phone keeps its own timeline. At 1× a
  copy is always kept, even with `keep` off; at any other speed nothing is, whatever `keepSpeeds` says. No phone switch
  guards it: it adds to a size-limited cache and changes nothing in the library.
- **Copies kept on the phone** (`CopyCache.kt`, `CopyProvider.kt` in `modules/smooth-motion`): a saved copy plays from
  `content://<app>.smoothcopy/copy/<name>/copy.mp4`, read as `DriveProvider` reads Drive. The phone fetches it in 4 MB
  pieces, four at once, from where the player reads up to half the limit ahead, into `cache/smooth-copies` (1 GB by
  default, **Kept on this phone** in Settings → Motion), apart from expo-video's cache of originals, so neither pushes
  the other out. A replay reads no network. The PC's `ETag` is checked on every piece; a copy that changed throws its
  old pieces away. The videos either side, and a tile a finger goes down on, get their first 8 MB ahead
  (`pc-copies.ts`). A saved copy buffers 1.5 s before it starts and after it runs dry, 30 s ahead up to 96 MB in memory;
  a live stream 0.5 s; anything else 0.1 s, 20 s ahead up to 48 MB. Unpairing empties it.
- **Copies cached by choice** (**Cache on phone**): the same store holds all of a copy and pins it, so it never goes to
  make room and plays without asking the PC. Pinned copies count against the same limit, and one that doesn't fit is
  refused. The phone notes what each is of in `smooth-copies.json` (`state/smooth-copies.ts`), which is checked against
  the store: it is in Android's cache folder, which the system may empty when space is short. **Save to Photos** is apart
  from it: a copy for other apps, joined from the cached pieces when they are all here, else downloaded.
- **Consequences:** the queue is not kept when the app quits. A PC too old for these routes leaves the phone playing the original, and says so.
- **Revisit if:** people want the queue to survive a restart.

### ADR-25: LSFG runs from the user's own Lossless Scaling, on the PC and the phone

- **Context:** Lossless Scaling's frame generator (LSFG 3.1) is a set of DirectX compute shaders and their weights
  inside `Lossless.dll`. It is proprietary, and the user owns a copy.
- **Decision:** a third engine, `lsfg`, that reads the DLL at run time. grabberX ships only its own programs.
  - PC: `grabberx-lsfg` takes the same ffmpeg pipes as `grabberx-smooth` and runs the DXBC as it is in Direct3D 11.
  - Phone: the PC translates the shaders to SPIR-V (dxbc-spirv, MIT) and sends them once per DLL version. The player
    shares hardware buffers between OpenGL and Vulkan, so no frame passes through the processor. Source frames go out
    one frame late; a frame not drawn in time is left out; a card that keeps missing, or a hot phone, steps down to lighter settings (ADR-23).
  - Or the phone translates them itself, from a `Lossless.dll` the user picks (**Settings → Motion → Lossless.dll**): the same dxbc-spirv commit is linked into the phone's library (`translate` feature).
    `scripts/lsfg/src/import.rs` reads the DLL's resources with every bound checked, writes the thread group size out (Adreno needs it), and refuses a shader that binds what the plan doesn't know. The
    shaders lie in `noBackupFilesDir/lsfg` (0700, files 0600) with a SHA-256 that is checked each time they are read; the DLL is deleted at once. They come before the PC's, and unpairing leaves them.
    The PC's files keep their format and names.
- **How it runs on Vulkan (`vulkan.rs`, `phone.rs`):**
  - Passes that don't need each other run at the same time (`schedule.rs`), and only a picture whose use changes gets a barrier. For each source frame 3.1 has 10 waves for 34 passes, and 4 has 66 to 81 for 267 to 332.
  - The shaders read and write the shared pictures themselves. Only a driver that doesn't let a shader write into one gets a copy.
  - One engine holds every tier (`lsfgTiers`): one device, one set of shaders, the same pictures. A change of tier opens nothing; the frame before is taken in again so the new tier has a history (`frames.rs`).
  - Only the features the shaders need are turned on, and formats and the queue are asked for, not assumed (`probe.rs`).
  - Card time on the RTX 4060 Laptop at 720p, for a source frame and a frame drawn, before and after: 3.1 at half detail 0.22 + 0.46 to 0.09 + 0.25 ms; 4 at full detail 2.07 + 0.13 to 0.89 + 0.11 ms. The pictures are
    the same to the byte. All tiers together take about 76 MB at 1080p for 4, where one took 54 MB. Not measured on a phone yet.
  - The order of 3.1's passes follows lsfg-vk 1.0.0 (MIT). Versions from 2.0 are CC BY-NC-ND: none of their code is used.
- **Measured** (animation clips, VMAF): level with open-svpflow Best at double the rate, slightly ahead from 4x.
  RTX 4060 Laptop, 1080p: 30 to 240 fps runs just over real time. iQOO 12, 1080p, 30 to 120: 11 ms of 33 at the
  phone's default (three quarters, performance), 23 ms at three quarters quality, 34 ms at full quality.
- **Consequences:** needs Lossless Scaling installed on the PC, and of the versions in it only 3.1 and 4 (ADR-50) are
  supported: no MIT source describes the older ones. The phone needs the PC once, or the DLL itself. Nothing taken from the DLL may be committed or packaged.
- **Revisit if:** a Lossless Scaling update changes the shaders' numbers or bindings; the helper then says so.

### ADR-26: One npm workspace with the apps in `apps/` and their shared code in a package

- **Context:** the phone app read the PC app's `src/lib` by path. Its Metro, TypeScript and Vitest configs mapped paths
  out of its own folder, it had a lockfile of its own, and nothing but care kept browser or Node code out of what both
  apps run.
- **Decision:** one npm workspace with one lockfile. No behaviour changes with it.
  - `apps/desktop/` (`@grabberx/desktop`): the Next.js app, its Playwright specs and configs.
  - `apps/mobile/` (`grabberx-mobile`): the Android app.
  - `packages/shared/` (`@grabberx/shared`): the code both apps run, imported as `@grabberx/shared/lib/<module>` and
    `@grabberx/shared/gallery/<module>`. It ships TypeScript source, which each app compiles.
  - `electron/` stays outside the workspace, with its own `package.json` and lockfile: it is the installed app, and
    `app.asar` must carry only the shell's own packages.
  - The root keeps `scripts/`, `build/`, `docs/`, the build and test tools, the npm scripts and the `overrides`.
- **The shared package stays platform-neutral** by the compiler and the linter, not by convention. Its
  `tsconfig.json` has neither `dom` nor Node types, `globals.d.ts` declares the few globals all three runtimes have, and
  a lint rule rejects imports of Node, `server-only`, Next, React and either app. Its only dependency is `zod`. The press
  and hold rules are in `gallery/hold-select.ts`; the PC's DOM hook (`apps/desktop/src/components/gallery/use-hold-select.ts`)
  and the phone's gesture use them.
- **One lockfile, two Reacts:**
  - The PC app has React 19.3.1 and the phone app 19.3.0, so both are installed, the phone's in
    `apps/mobile/node_modules`. `experiments.autolinkingModuleResolution: true` in `apps/mobile/app.json` keeps the
    phone's bundle to its own copy.
  - `@babel/runtime` 7 takes the root and the 8 that `@base-ui` needs is nested under it. Expo's packages ask for 7, so
    `apps/mobile/dependencies.test.mjs` fails if a regenerated lockfile hoists the 8.
  - Nothing assumes where npm puts a package: `smooth-motion/android/build.gradle` asks Node for `expo-video`
    (`require.resolve`), and `app.json` names the fonts by package, not by path.
  - `overrides` work only in the root `package.json`. Metro keeps Expo's defaults; the repo root is never a
    `watchFolders` entry, because a media library can sit there.
- **The repo root is still the media root from source.** Next may be started from the root or from `apps/desktop`, so
  `devRoot()` (`apps/desktop/src/server/dev-root.ts`) walks up to the `package.json` with `workspaces` to place the
  library, `.gather` and `build/`. It throws in the packaged app, which takes its paths from the environment only.
- **Standalone output nests.** The tracing root is the repo root, so Next mirrors the workspace:
  `apps/desktop/.next/standalone/apps/desktop/server.js`, with `node_modules` at the top. `boot.cjs` stays at the top
  and requires `./apps/desktop/server.js`, so the shell starts the same file as before. `scripts/after-pack.cjs` copies
  the top `node_modules` and, when there is one, `apps/desktop/node_modules`.
- **CI:** the `mobile-check` job installs only the phone's workspace (`npm ci -w apps/mobile`) on Linux, so an import that
  resolves only through the PC app's packages, or is written in the wrong case, fails there. `promote` waits for it.
- **Consequences:**
  - `apps` and `packages` are reserved account names. `src`, `e2e`, `public` and `mobile` stay reserved, because a
    checkout from before the move still holds ignored files in them.
  - `next dev` writes its upgrade reminder into the project it runs, so `apps/desktop/AGENTS.md` is committed;
    `agentRules: false` turns off its other block.
- **Revisit if:** both apps can use one React version, or a third app needs the shared code.

### ADR-27: The phone's background parts are one native module that asks the PC

- **Context:** download notifications, the app lock and the home screen widget all have to work while the app is
  closed, where no JavaScript runs. The PC never reaches the phone (ADR-11), and the lockfile can't take a new package
  without an install.
- **Decision:** `apps/mobile/modules/phone-services` (Kotlin, autolinked like `system`) holds all three, with Android's
  own APIs and one AndroidX library (`androidx.biometric`), fetched by Gradle like the rest of the build:
  - **Notifications:** a `JobScheduler` job asks `GET /m/api/downloads` every 15 minutes (Android's shortest) and about
    every minute while a run is queued or going, then posts what ended since the last look. Run ids already looked at
    are kept (300), and a new pairing or a newly turned-on choice first notes what's there without announcing it.
    Simulated runs never notify; a scheduled update that found nothing new doesn't either. A run that finished with
    files that couldn't be downloaded counts as failed.
  - **New posts:** with **Tell me about new posts** on (off by default), the same job reads the PC's last check from `GET /m/api/account` and tells
    once of each account that has new posts, until it was updated. It waits for a check to end, and the first look only notes. **Update all**
    asks for an unlocked phone and sends `accounts.update` in a job of its own, since a receiver may not wait for the network.
    It follows only a check made with **Check for updates**: scheduled updates download at once and have their own notice.
  - **The PC session** goes from the app to the module on every start. Its token is sealed with an AES key that stays
    in the Android Keystore, so a backup of the app's files can't replay it.
  - **App lock:** `BiometricPrompt` with a fingerprint, face or the screen lock (`BIOMETRIC_WEAK | DEVICE_CREDENTIAL`),
    asked again when turning the lock off. A phone whose screen lock was removed turns the lock off rather than shut
    its owner out. On Android 13 and later the recent apps screen shows a blank card while the lock is on.
  - **Widget:** the app writes `widget.json` (up to 40 pictures: a saved copy or thumbnail on the phone, and the PC's
    480 px thumbnail) when the library changes and when it is left. The widget draws a random photo or the latest four
    from the phone's copies first and the PC only when it answers; a session goes only to its own PC.
  - The choices live in the module's `SharedPreferences`, not `prefs.json`, so the job and the widget read them with
    the app closed.
- **Account health** is worked out on the PC: a whole-account run that saved and skipped nothing and logged a private,
  missing or suspended account stores `accountProblem`, and the library entry carries `health` (`account-health.ts`).
  A renamed account can't be told from a deleted one (the PC keeps no user ids), so both read "Not found, renamed?".
- **Revisit if:** the PC gets a way to reach the phone (push), or the widget needs more than one account at a time.

### ADR-28: Two phone apps, one for releases and one for pre-releases

- **Context:** the only way to try a version on the phone was to install it over the one in daily use.
- **Decision:** CI builds the same code twice. `grabberX.apk` is `com.grabberx.mobile`; `grabberX.beta.apk` is
  `com.grabberx.mobile.beta`, with its own name and icon, so Android keeps both with their own data. `GRABBERX_VARIANT`
  (`apps/mobile/app.config.js`) is the only difference. Both are on every release, with one version. In Obtainium the
  normal app follows full releases, and the beta also pre-releases.
- **A version for the beta only:** `[beta]` in the pushed commit's message keeps CI from promoting the release.
  Without it every green build is promoted as before, and both apps get it.
- **Consequences:** each app is paired with the PC on its own (the PC lists the second as "Android · grabberX Beta").
  A release held back is held back for PCs too, because they follow the same "latest release". An Obtainium entry made
  before this has to get an APK filter, since a release now has two APKs.
- **Rejected:** Gradle product flavors. `expo prebuild` writes the Gradle project, so they would need a plugin of their own.

### ADR-29: One budget of requests per site

- **Context:** X limits requests per sign-in. Checking 40 accounts took about 160 requests: two processes each, and
  each looked up the account and read a page. The first limit ended the check for X, always in the same alphabetical
  order, and the time X asked to wait was thrown away.
- **One pass:** photos and videos come from one walk of the profile. gallery-dl picks a folder once per post, so its
  `directory` postprocessor picks again per file.
- **The budget** (`apps/desktop/src/lib/request-budget.ts`): per site and 15 minutes, starting at 100. It falls to 70%
  in a window where the site said no, and grows 5% after one that was used up without a no. gallery-dl does not report
  its requests, so they are estimated (2 for a process, 1 for every 20 files); the budget learns in the same unit.
- **Who waits:** a check waits and goes on by itself, also after a restart. A scheduled update waits in the queue. A
  download the user starts never waits; it only counts. The post count lookup is skipped.
- **Order:** see ADR-32.
- **The X List** (opt-in, `apps/desktop/src/server/x-list.ts`): the List's timeline answers for everyone on it. It is
  believed for an account only if it reaches back to when that account was last up to date, and for 7 days after the
  account itself was asked, because a List can leave posts out.
- **Not verified:** the numbers against a live X account. They are starting points that the budget moves.

### ADR-30: One reading of the account folders, and pages that get only changes

- **Context:** the gallery, the counts and the thumbnail warmer each walked the folders, and a new file made each ask
  every file of the account for its size. An open account page then got the whole list again, about 4 MB for 20,000 files.
- **Decision:** `apps/desktop/src/server/media-tree.ts` reads for all of them. A folder with the same modified time is
  not listed again; in one that changed only new names are asked. A file replaced under its own name is seen within 10
  minutes of the folder's next change, or at once after **Refresh**.
- **Pages:** the server names each list it hands out. An open page sends that name to `/api/library/changes` and gets
  the files added and removed since, or the whole list when the server no longer knows it.
- **Thumbnails** are named after the file's name, size and time, not its path, so a renamed account and a moved library
  keep them. Those made by 1.1.19 and before are renamed when they are first needed.

### ADR-31: Posts are found by caption and date

- **Decision:** captions come from the files **Save metadata** writes, copied into `captions.sqlite3` (FTS5 with
  trigrams, which finds parts of words and works in Japanese). The index is brought up to date when a search runs. Dates
  come from file names, so they work for every post.
- **Consequences:** a post saved without metadata can't be found by its words. Deleting the database costs one re-read.
- **Changed by ADR-53:** downloads now note captions down by themselves, and deleting the database would lose those.

### ADR-32: Accounts are asked by what they post and how often they are opened

- **Context:** checks went by waiting time alone. Scheduled updates also used the usual gap between posts, which took
  one evening with ten photos for an account that posts every few minutes, and let busy accounts use up the requests.
- **Decision:** `score = posting rate x interest x (days since the last check)^2`, highest first, for scheduled updates
  and **Check for updates** alike (`apps/desktop/src/lib/update-pace.ts`). Posts within an hour of each other count as one,
  recent ones count more. Interest is 1 to 9, from the days the account was opened on, halving every two weeks.
- **Why squared:** it keeps the total time that posts wait, weighted by interest, lowest for a given number of requests.
  An account that posts 100 times as much is asked 10 times as often, and every account gets its turn.
- **Leaving out:** a scheduled pass skips an account until its own wait has passed (6 hours to 14 days). The waits stretch
  until a day's updates fit in 4 of the site's 96 windows, so they follow the budget of ADR-29.
- **Opened accounts:** the page asks about its account when the last check is old for it, at most once an hour and only
  while nothing is downloading and the site takes requests. It shows the count and downloads nothing.
- **Phones** report an opened album on `GET /m/api/account` with `opened=1`; it counts as interest and asks no site.
- **Measured:** in a simulation of 60 accounts with equal requests, posts of accounts opened daily were found in about
  half the time when requests were tight (6 h instead of 13 h), and others took about a third longer. Not measured on a
  real library.

### ADR-33: Glass looks again once per file, and at a thumbnail

- **Context:** in Liquid Glass every picture that loaded in the viewer made each of its 14 glass buttons draw what lies
  behind them, full-size photo included. The filmstrip loads dozens while it scrolls, which froze the viewer.
- **Decision:** the strip's pictures and those passing in a scroll are ignored, and a file gets one look when it has come
  to rest (`useGlassOverMedia`). `data-glass-src` names a small picture for the glass to draw instead of the big one.
- **Frames** of the strip are memoized, and `?file=` is written 150 ms after the last change, because the router redraws
  the page for each new address.

### ADR-34: A shadcn look made of shadcn's own components

- **Context:** the user wants a third desktop look, made mostly of shadcn/ui components.
- **Decision:** the components are copied into `apps/desktop/src/components/shadcn` (Base UI version, Nova style, from
  shadcn's repository at `e6e247e`, MIT). The app's shared controls (`components/ui`) choose by look, so pages are
  written once. Colours are shadcn's neutral theme, and the app's tokens point at them (`shadcn.css`), so what has no
  shadcn component still matches.
- **Not the CLI:** `components.json` belongs to the Liquid Glass kit, and the registry couldn't be reached where this was
  made. A script merged the style's class names into the components, as the CLI does. Their lucide icons were replaced
  with the app's inline SVGs.
- **Renamed:** the app's blue was called `accent`, which means a hover colour in shadcn. It is `link` now.
- **First paint:** the same cookie as ADR-20, so the server sends the right controls.
- **Consequences:** three renderings of each shared control.

### ADR-35: A folder is deleted into the Recycle Bin, or not at all

- **Context:** the user wants to delete an account's folder, and to have it go with its last file. A mistake here costs
  a whole account, and its archive with it.
- **Decision:** `account-removal.ts` is the only place that does it. The folder must be a real folder directly in the
  library, hold `archive.sqlite3`, and have no run, rename or other delete going.
- **Recycle Bin only:** where the bin is off, smaller than the folder, or missing on that drive, the folder is left alone.
- **Moved by the app, not by Windows:** told to recycle a folder (`SHFileOperation`), Windows reported success and the
  folder was not in the bin when a path in it was over 260 characters, which long TikTok names reach. So the app renames
  the folder into `$Recycle.Bin` itself and writes the record beside it. A rename happens whole or not at all and can't
  delete anything; an open file stops it. Files deleted from a phone go the same way, as the old way lost them too. Explorer lists and restores the folder as any other (tested on Windows).
- **With its last file:** off by default. The folder is read again from the disk, and only the archive, the notes
  beside photos and videos, and Windows' own `desktop.ini` and `Thumbs.db` may be left in it. Anything else keeps it.
- **Undo:** favorites, album posts, the pause and the Drive choice are kept in memory for 30 minutes. Undo moves the
  folder back and puts them back. After a restart the folder can still be restored from the Recycle Bin, without them.
- **Google Drive** is never changed. Its files are no longer listed, as with a deleted file.

### ADR-36: The phone downloads by itself when the PC is out of reach

- **Context:** the PC is off while the user is away, so a phone that only asks the PC can't download anything. Both use the
  same sign-in, and the sites count requests per sign-in.
- **Decision:** the phone runs gallery-dl itself, keeps what it downloads, and hands it to the PC when the two meet. The
  PC's library stays the main one. Sync only ever adds: nothing deleted on one side is deleted on the other.
- **gallery-dl on Android:** Python 3.13 from Chaquopy (MIT) in the module `apps/mobile/modules/phone-downloads`. A phone
  may not run a program it downloaded, so gallery-dl runs inside the app's process. `grabberx_engine.py` imports it
  afresh for each run, hands its output over line by line, and makes `time.sleep` end on Stop. gallery-dl itself is not in
  the APK: the first download fetches its wheel from PyPI and checks its SHA-256, and it looks for a newer one every three
  days. A site that changes doesn't wait for an app release, and gallery-dl's licence (GPL-2.0) stays its own.
- **The same command:** `phoneSteps` is `buildCommand` with the phone's folders, Windows' rules for file names and no browser
  cookies, so a file has one path and one archive entry on both.
- **Sign-in:** the site's own page in a WebView. Only the session is kept, encrypted with a key in Android's keystore, given
  to gallery-dl in memory, and never sent to the PC or written to a log.
- **Work in the background:** a foreground service, one download at a time, the queue in SQLite. Android 15 allows it six hours
  a day with the app closed; what is left goes back in line and continues when the app opens. A run that was cut off goes on
  without "stop after n files that are here", which would end it at its own files, and on X and Instagram at the page it had come to (ADR-52).
- **Taking turns at a site:** with the PC in reach the phone asks before a run and every 25 s during it
  (`POST /m/api/phone/lease`). The PC refuses while it downloads from that site, and holds its own runs for the site while the
  phone has it. The phone's requests count in the PC's request budget. A phone that goes away lets go after 90 s. Out of reach,
  each follows the limits the site itself sends.
- **Never twice:** the phone reads each account's archive and update plan from the PC (`/m/api/phone/accounts`,
  `/m/api/phone/archive`) whenever the archive changed. Each file the phone sends brings its archive entry, added after the file is in place. The
  PC never replaces a file, and one it knows but no longer has was deleted there and stays so.
- **No gap in an account:** an update starts from the last run that read the whole account. The phone's run is therefore recorded
  on the PC first, as cut off, and marked done only once every file has arrived (`phone-sync.ts`). Until then the PC starts
  from its older checkpoint. The phone's own updates go by what its downloads said of how far they got (ADR-52).
- **Files in transit:** parts of 8 MB, continued after a lost connection, checked by SHA-256 as a whole, then renamed into place.
- **Who updates** is the user's choice (Settings → Phone → **Update accounts with**, `core/update-with.ts`): **Automatic** is the PC, and the phone
  while the PC is away; **PC** and **This phone** hold always. It is about updates started on the phone, each update button there asks
  `useUpdatesHere`. The PC's own buttons and its automatic updates run on the PC whatever is chosen, because the PC can't reach a phone (ADR-11).
- **Check for updates** runs on the phone too (ADR-58).
- **Not done:** scheduled updates on the phone, and Pixiv, whose login gallery-dl makes on a PC.

### ADR-37: A phone may read Google Drive by itself

- **Context:** with the PC off or out of reach a phone showed only what it had saved, although the files are on the user's
  Google Drive. Until now the sign-in and the encryption keys never left the PC (ADR-21).
- **Decision:** a per-phone switch, `canUseDrive` (**Can view Google Drive away from the PC**), off by default. While it is
  on, the PC hands that phone the sign-in and the keys, and the phone lists, decrypts and plays files straight from Drive.
  Nothing is typed on the phone.
- **The revised boundary:**
  1. With the switch off, no client ID, secret, token or key is ever sent to that phone. Being paired, or having any other
     switch, gives none of it. `POST /m/api/drive/access` checks the switch before it answers and again just before it sends.
  2. With it on, the phone holds the same power over grabberX's Drive files as the PC: Google has no read-only form of
     `drive.file` that an existing sign-in could be narrowed to. That the phone only reads is a property of its code
     (`DriveApi.kt` has one request to Drive, a `GET`), not of the token.
- **The hand-off:** the answer is encrypted on its own, under the connection's own encryption (ADR-18). The phone makes a
  P-256 key pair and sends the public half. The PC answers with ECDH against a key made for this one answer, HKDF-SHA256
  and AES-256-GCM (`phone-access.ts`, `GrantBox.kt`). The payload is the OAuth client, the refresh token, the root folder,
  the keyring and the paths deleted on the PC. The phone names the version it has, and an unchanged one is answered
  without any secret.
- **One key per phone:** the phone sends its public key with the one-time pairing code, and the PC refuses any other (409),
  so a copied session cookie can't be used to have the secrets sealed to someone else. The key is never taken on first
  use. A phone that paired without one, or lost it, pairs again.
- **On the phone** (`modules/drive-viewer`, Kotlin): everything secret stays on the native side and never reaches
  JavaScript. It is in one file outside Android's backups, encrypted with a key in Android's keystore. Nothing logs it.
- **Taking it back:** the phone asks the PC whenever it reaches it. With the switch off, sync off, or the PC signed out, it
  deletes the sign-in, the keys, the list and the previews. Unpairing deletes its key pair too. A PC whose key file
  is damaged answers 503 and the phone keeps what it has, because "no keys" would replace good ones.
- **Reading:** the listing is one query for everything under `drive.file`, put together in JavaScript (`drive-files.ts`).
  The phone asks where Drive's list of changes starts before it lists, and keeps the items as listed
  (`drive-items.json`) and that place (`drive-changes.json`) in its cache. After that it reads only what changed
  (`changes.list`, usually one small request, every 3 minutes while Drive is shown) and applies it
  (`applyDriveChanges`); a look that finds nothing writes nothing. A place Google no longer knows ("stale") lists
  everything again. So does new access after a list that held items the phone had no key for (`locked`): the root folder is on
  Drive before the encryption key is made, so the first access can come without one, and such an item never counts as
  changed. The list is made again from `drive-items.json` when Android cleared only `drive-files.json`. The
  players open `content://` addresses of a provider no other app can reach; it fetches two megabytes at a time (a photo
  up to 24 MB in one request, as the viewer reads it whole), up to four pieces ahead for a reader that keeps reading in
  order, and hands on only blocks whose tag matched. Fetched pieces are kept in `drive-pieces` in the app's cache (600
  MB) exactly as Drive sent them, so an encrypted file stays encrypted there and is opened on each read; a second look
  costs no network, and a piece that no longer opens is fetched again. A local web server would have been open to every app on the phone. This needs
  Android 8. The phone renews its access token with Google itself.
- **Requests** (`DriveApi.kt`): one OkHttp client for the app, so requests share connections (HTTP/2 where Google offers
  it). Lists come gzipped, which Google does only for a user agent that names gzip, and without pretty-printing; file
  bytes are asked for uncompressed, as a compressed answer has no byte ranges. 429 and 5xx answers and lost connections
  are asked again twice, after Google's `Retry-After` or a short backoff; so is a 403 whose reason names a rate limit
  (any other 403 is not). At most twenty requests run at once (`Lanes`): the file being opened first, then pictures on
  screen, then what is fetched ahead, which leaves some places free. A "slow down" answer halves the places, and they
  come back one by one as requests go well. A video read in order has the next eight pieces (16 MB) fetched ahead at
  once, also after a jump back to its start. While one page of a list is read the next two are fetched, and records and
  large pieces are opened on several cores (`Cores.kt`). Preview addresses from the last list are used for an hour, so a
  plain copy's preview takes one request and not two.
- **Previews ahead** (`use-drive-ahead.ts`, `drive-ahead.ts`): in an album, the phone fetches the previews of the rows
  on screen, then three screens in the direction of the scroll, then one back, into its preview store (512 MB). The rest
  of the album follows, nearest first, on any network and in Battery Saver too, up to 15,000 (about 400 MB, so the
  last fetched don't push out the first). Each new list replaces what hadn't started. A shown preview is marked as used, so the store drops
  the longest unused first, and it is trimmed as it fills. A tile whose encrypted copy's preview fails is not filled
  with the whole file; a plain copy, whose preview Google may lack, still is.
- **When:** only while the PC can't be reached, but for the first list, which is read as soon as the PC hands over access:
  read at the first time away, it could take minutes over mobile data. If it still has to be, it shows as its pages
  come (`partial`), and what isn't there yet says that Drive is being read (`driveWaitWords`), not that the PC is away. A copy saved on the phone comes first, then Drive. Without any connection
  nothing is asked of Drive at all (`canAskDrive` in `core/connectivity.ts`, from Android's own word on the network): its
  files stay listed, and none counts as readable. A phone whose PC
  couldn't be reached the last time it asked (`drive-away` in its cache) shows Drive's saved list as soon as it starts,
  instead of after the PC's address times out (3 s); the first answer from the PC ends that. The app's start waits for that,
  and for everything else the first screen can do without, only so long (`within` in `core/start.ts`): until the start
  is over the app draws nothing, and Android's keystore can hang.
- **Same format, two programs:** `fixtures/format-v1.json`, written by the PC's code, is read by the tests of both sides.
- **Accepted risks:**
  - Someone who actively changes traffic on the Wi-Fi at the moment the switch is first used could pass off a key of their
    own. Use the Tailscale address to rule that out; merely listening is not enough.
  - Turning the switch off can't reach a phone that is lost and never comes back. Remove grabberX's access in the Google
    Account, which ends the refresh token everywhere, and sign in again on the PC. Keys the phone held still open copies
    of encrypted files someone already has.
- **Actions while away** (`core/file-permissions.ts`): Save to phone and Share read the file through the provider, like a
  kept file, and a copy of another size than listed is thrown away. A favorite waits on the phone in
  `pending-favorites.json` (`core/pending-favorites.ts`), one entry per post, the last press counting. It is laid over the
  PC's list and never written into it, so an old list can't undo it, and it is sent when the PC answers. One the PC refuses
  (**Can change favorites** off) is dropped. Nothing is written to Drive, and deleting needs the PC.
- **Not done:** playing through Drive while the PC is there.
- **Revisit if:** Google offers a sign-in that can be narrowed to reading.

### ADR-38: Offline saving by rules, on both sides

> The rules, presets, profiles and the plan are gone (ADR-40). What the phone keeps by itself, **Keep on this PC** and the
> smaller sizes made on request stay; those are made by `CopyMaker` in `server/offline/copy-maker.ts` now.

- **Context:** offline saving had one choice for every account (all files or the newest N, images or videos, one quality,
  one storage limit), and a phone saved only what the PC planned, so nothing could be kept while the PC was out of reach.
- **Decision, on the PC** (`.gather/offline.json`, version 3; versions 1 and 2 still load, every new setting starting
  at today's behaviour): the listing and the plan now go by rules worked out in `packages/shared/src/lib/offline.ts`,
  shared by both apps and the routes.
  - **What phones list** (`/m/api/offline/index`): `selection` is `all`, `newest` (`newestCount`) or `days`
    (`newestDays`, by the post date in the file name, else the file's time). An account's rule
    (`accountRules[folder]`, `effectiveAccountRule`) can list it whatever `accounts` says (`mode: "copies"`),
    list it with thumbnails only (`"thumbs"`), keep it off phones (`"hidden"`), or set its own `selection`,
    `newestCount`, `newestDays` and `media`. The index's signature holds the rules, and the day when anything goes by days.
  - **What gets a copy** (`/m/api/offline/plan`): `favorites` (`normal`, `first`, `only`), `maxFileMB`,
    `maxVideoMinutes`, and per account `quality`, `budgetMB` and `priority`. `copyRefusal` says why a listed file gets no
    copy; the status counts them (`skipped`). The room goes by tier (favorites first when asked, then accounts by
    priority, `planTierOf`) and then by `order` (`newest`, `oldest`, `smallest`). An entry carries `tier` when it isn't 2
    and `preset` when its account's quality isn't the plan's; a phone from before ignores both and still works. The plan
    is shaped once per listing and settings (`shapePlan`), not per copy.
  - **Quality `original`** sends each file as it is: the engine records a `pass` marker and converts nothing (gif, webm
    and mov keep their own type).
  - **Lanes:** `imageWorkers` (0 is the old choice by processor) and `videoWorkers` lanes work; the others wait. Videos
    wait for a download only while `waitForDownloads` is on. `offline.retry` (phone) and **Try again** (PC) forget the
    copies given up on.
  - One account's rule is changed with the patch key `accountRule` inside the one write, so a phone and the PC changing
    two accounts don't undo each other; `accountRules` replaces them all (an imported profile). A bad rule in the file
    drops only itself.
  - **Presets** (`OFFLINE_PRESETS`) set several global choices at once. **Profiles** export and import the choices as
    JSON (`offlineProfileText`, `parseOfflineProfile`), never `enabled`, pauses or the folder.
- **Decision, on the phone:** besides collecting the plan (now with `syncWorkers` side by side and waiting for a charger
  or an unmetered network when asked; `isCharging` and `isUnmetered` in `modules/system`), the phone keeps whole files
  by itself (`core/keep.ts`, `core/keep-engine.ts`, in `Paths.document/kept`, apart from the PC's copies): files kept by
  hand (**Keep on this phone**), every file or the newest N of chosen accounts, favorites, and what was
  opened (after 1.5 s in the viewer) within a room of its own, the oldest opened going first. A kept file comes from the
  PC while it answers, and from Google Drive's provider while away (ADR-37), so detached mode can save too. Nothing is
  chosen before there is a list, since an empty one would let everything go. Unpairing deletes them; clearing the offline
  copies does not (ADR-39).
- **Decision, Drive on the PC:** `drive.json` `keepOnPc` names Drive-only accounts kept whole on the PC. Their files are
  downloaded into the Drive cache after each catalog pass (`server/drive/keep.ts`), are never pruned and don't count
  toward `cacheLimitMB`. Eight come at once, at most 512 MB together. When Google refuses, the rest waits for the next pass.
- **Not done:** smoothed copies are not part of the plan; a kept file absent from today's list is removed and comes back
  with it.
- **Decision, smaller sizes of what the phone keeps:** files and accounts kept by choice carry a quality for photos and
  one for videos, from the presets of the offline copies (`KeepPrefs.qualities`, `KeepAccount.quality`; left out means
  the original). The PC makes them on request at `GET`/`HEAD /m/api/media/copy?account=&path=&v=&quality=` (session only),
  apart from the plan: with offline copies off, for any file, and past pauses and the battery rule, since a person asked.
  `OfflineEngine.request` does it in lanes of its own (two photos, one video) with the plan's cache, keys and converter; a
  copy is safe from pruning for an hour after the phone last asked. The header `x-grabberx-copy` says `ready`,
  `preparing` (a `HEAD` gets `202`, a download `503`), `refused` (the phone then keeps the original) or `changed`. None of them
  means a PC from before this, which the phone's settings say. The name of a held file ends in its quality, and only a
  file of the original's size counts as the file itself for Save, Share and zooming (`wholeUriOf`). While away a smaller
  size waits for the PC; originals still come from Google Drive. A changed quality replaces the file once the new one is in.

### ADR-39: One Storage page, and each kind of data cleared by what owns it

- **Context:** limits were typed in MB in four tabs on two apps, and some data could be neither seen nor cleared.
- **Decision:** Settings → Storage on both apps (`docs/DESIGN.md` §8.4). Every size, range, label and sentence, and what a lower
  limit removes, is in `packages/shared/src/lib/storage.ts`, so the two apps can't disagree. Stored settings are as before:
  whole MB, and GB for processed videos.
- **On the PC** `server/storage.ts` reads the sizes (`pcStorage`) and hands each Clear and limit to the code that owns the data.
  Only `PC_CLEARABLE` can be cleared: the library, archives, Drive keys and sign-in, favorites and run records have no id
  there. Clearing the Drive cache leaves the accounts kept on the PC, and refuses while the catalog can't say which they are.
- **For a phone:** `GET /m/api/storage` (session only) and the actions `storage.clear` and `storage.limit` (`canChangeSettings`).
  An older phone never asks. A PC from before answers `404`, and the phone then builds its rows from the settings it
  already gets and uses the older actions (`apps/mobile/src/core/storage.ts`).
- **On the phone** the sizes are read off the app's thread (`folderBytes` in `modules/system`, and each native module for its
  own data) and only while the tab is in front, never at startup. Clearing goes through the owner, so it is safe while
  something plays or is being fetched: `KeepEngine.clear` ends the downloads under way first, or a file would be put back as it
  finished; smooth copies and Drive pieces in use are closed by their own caches; played videos are refused while one is
  open. A kept file that is still wanted is saved again, unless the choices go too (`clearKept(true)`).
- **Limits that are new on the phone:** opened Drive files and Drive thumbnails (`grabberx.drive-room`, 600 and 512 MB unless
  changed) and played videos (`video-room.txt`, 512 MB). expo-video takes a limit only while no player exists, so a change
  made while one is open counts from the next start, and the message says so. Glide's 250 MB can't be changed.
- **Google Drive access removed on the phone** is remembered (`driveOff` in the phone's prefs), or the next refresh would fetch
  it again from a PC that still allows it. Pairing again starts without it.
- **The library list** is replaced, not emptied: the whole list is fetched first and swapped in, so nothing on screen goes blank
  and an empty list never reaches the engines, which would let go of everything they keep.
- **Not done:** files the phone downloaded itself are not counted and can't be deleted here; they stay under **By account**.

### ADR-40: No automatic offline copies; thumbnails are saved when asked

- **Context:** the PC made a smaller copy of every file that fit a budget and phones collected them (ADR-13, ADR-38). With
  Google Drive on the phone, files kept by choice and opened files kept, nobody needed it, and it was the largest set of
  settings in the app. Saving thumbnails on the phone was tied to its switch, so with it off a phone saved none.
- **Decision, removed:** the plan, the lanes that worked by themselves, account rules, presets, profiles, the folder choice,
  the phone's collecting, its limit and its sheet. `.gather/offline.json` (version 4) holds only `pcCacheMB`.
- **Decision, kept:** every phone lists the whole library, always. A smaller size a phone asks for when it keeps a file
  (`/m/api/media/copy`) is made by `CopyMaker`, which does nothing until then: two photos and one video at a time, at most
  `pcCacheMB` in `offline-files/`.
- **What was saved goes once:** `retireAutomaticCopies` deletes the old copies on the PC, also from a folder the user
  chose, by grabberX's own names only, and then writes version 4 so it never runs again. The phone deletes its `copies`
  folder. The library, kept files and Drive are not touched.
- **Older phone apps** get answers they can read: the index says `enabled: false`, `/m/api/offline/plan` an empty plan,
  `/m/api/offline/file` a `403`, `/m/api/settings` the few offline fields they can't do without, and `offline.save` a sentence
  that asks to update the app. Don't remove these while such apps are about.
- **Thumbnails on the phone** (`core/thumb-engine.ts`, `ThumbEngine`): **Save all thumbnails** saves what is missing, six or
  more at a time (ADR-41); what is here is read from the disk, so it goes on where it stopped, also after a
  restart (`prefs.thumbs.saving`). A person who taps it is not made to wait for Wi-Fi, a charger or Battery Saver.
  **Keep thumbnails up to date** (`keepUp`, null until chosen) saves those of new files and does wait. Thumbnails of
  files that left the library go, never on an empty list. A `403` means a PC from before this.
- **Order of places** (`thumbSources`): with the PC there, the saved thumbnail shows at once under the PC's sharper one. Away,
  the saved one, then Google Drive's for a file that has none here. Nothing fetches all of Drive's thumbnails: only those
  of the album that is open (`useDriveAhead`), and never one that is saved.
- **Size:** measured over 404 thumbnails of a library of 26,601 files, one takes 7.9 KB, so all of them about 206 MB. The PC's
  `offline-thumbs/` holds 1 GB. It makes them from the desktop's 480 px thumbnail where there is one, about 22 ms each.
- **The list stays current** without the plan's requests: the app asks for it every two minutes while it is open and the PC
  is there, and gets a `304` when nothing changed.

### ADR-41: Saving on the phone goes on in the background, up to 128 files at once

- **Context:** thumbnails, kept files, smoothed videos and saves to the gallery stopped as soon as the app left the screen, so
  the user had to keep it open. At most 4 kept files came at a time, and Expo's downloader never asks one server for more
  than 5 things at once, whatever the setting.
- **Decision:** the engines stay in JavaScript, one implementation for all cases, and Android only keeps them awake.
  `src/state/saving.ts` holds the one set of engines and decides when they run; it is not in React, because the app's screens can go
  while saving goes on. `src/core/background.ts` is the part without Android, with its tests.
  - **Leaving the app** with something being saved starts `SavingService` (`modules/phone-services`, `Saving.kt`), a `dataSync`
    foreground service with a notification, a wake lock and a headless task. React Native stops its timers with the screen unless such a
    task runs. It ends once nothing is left, after 3 minutes without progress, on **Stop**, or at Android's limit of 6
    hours a day. It starts 1 s after leaving, so a permission question shows no notification.
  - **App closed:** `SavingJobService` runs about every hour, on a network that isn't metered, with the battery not low, and on
    a charger when that is set. It starts the app's JavaScript without screens (`src/entry.ts` registers the task,
    `src/state/saving-job.ts` makes the engines), reads the PC's list, and saves for up to 9 minutes. If files were still coming, or
    only Wi-Fi or a charger was missing, it asks for one more run soon. It is planned only when something is chosen to be kept.
  - A job goes only to the PC, never to Google Drive, and its `KeepEngine` runs with `onlyAdds`: nothing is let go of where
    the person can't see it.
- **One set of engines:** two would write the same files. Whoever starts one calls `takeOver` first, which stops the other. This
  also covers Android taking the app's screens away while its JavaScript lives on, where the old engines used to stay.
- **At once:** `packages/shared/src/lib/at-once.ts` has the choices. The PC says what it takes with `/m/api/access` (`limits`);
  one from before that gets 32 at most, since it drops a phone's 65th connection. `Transfers.kt` (`modules/system`) downloads with a queue
  of 160. Smaller copies are asked for 32 at a time, as the PC makes one or two at once, and Google Drive 8.
  `KeepEngine` counts the room of files on their way, so many large ones together don't fill the phone.
- **Left as they are:** uploads to Google Drive (8), which Google limits per account, and runs at the same time (1 to 3), as each
  site has one budget (ADR-29).
- **Consequences:** some phones end background work early whatever an app does; the job then goes on from what is on the
  disk. No emulator or test covers `Saving.kt`: try it on a phone, with the screen off and with the app swiped away.

### ADR-42: A site gallery-dl doesn't know has its page read

- **Context:** **Other URL** failed with "Unsupported URL" on every site gallery-dl has no extractor for. Of 14 such pages
  tried, none worked. gallery-dl.exe has yt-dlp inside, which knows many more video sites, and a `generic:` page reader. grabberX
  used neither, and turning them on is not enough: yt-dlp's files have no extension until they are downloaded, so the run's
  `--filter` drops them all and the run still ends well; and `generic:` takes every size of a picture (596 files for
  about 120 pictures on one page), the site's icons, and broken addresses out of `srcset`.
- **Decision:** when gallery-dl says "Unsupported URL", the queue and **Check for updates** run the same command again with
  `-X scripts/extractors` and `page:` before the address (`pageStep` in `command.ts`). Our extractor
  (`grabberx_page.py`) runs inside gallery-dl, so the filter, folders, archive, sign-in and output stay as they are.
  1. It asks yt-dlp. A video it finds is taken, as MP4 where there is one, and the page's pictures are left alone.
  2. Without a video it reads the page: each picture once, in the largest size the page names (`srcset`, a link to the full file, lazy
     attributes, the original of a WordPress size), without icons, menus and side columns. A page drawn by scripts
     is searched for addresses in its data.
- **gallery-dl is always asked first**, on every run, so a site it learns later is read by its own extractor. That costs a second.
- **Names and archive keys** are ours: a picture is `<name>_<8 characters>.<ext>`, as many sites call files `1.jpg`, and its key
  is its address without the size. Don't change either, or every such account downloads again.
- **One process**, also with parallel downloads on: each worker would load the page and ask yt-dlp again. "Stop when caught up"
  is off for pictures, because a page can have its new ones anywhere.
- **The pages after it** are read too, up to 100: an address that differs only in its page number, or the page's own link to the next.
  "The next post" has no page number and is not followed, or one article would lead through a whole site. An update stops
  at the first page with nothing new.
- **On the phone** (ADR-36) the same file runs in the phone's own gallery-dl: `phone-downloads/android/build.gradle` takes it from `scripts/extractors`, and
  `Engine.kt` fetches yt-dlp from PyPI when a page is first read. There is no ffmpeg, so a video comes as a file that has its sound.
- **gallery-dl from 5 December 2026 on** refuses a small file whose size the server doesn't say, if it all came at once. The page reader corrects
  the count for its own downloads (`_count_the_start`). gallery-dl's own extractors still have that fault, and say so as a failed file.
- **What a page gives only to a browser** is ADR-43.
- **Alternatives:** cyberdrop-dl knows about 120 more sites, mostly forums and file hosts, but needs Python, 105 MB and a database of its
  own, which our archive and folders know nothing of. Tried: it runs without a window and downloaded an archive.org page, but answered
  "Unsupported URL" for three pages of sites it doesn't list, and for a browser check it wants one more program (FlareSolverr). JDownloader needs Java and an account of its own to be driven. Loading pages in a hidden
  browser found fewer pictures than reading them did.

### ADR-43: A browser window reads what a downloader isn't given

- **Context:** some pages give the page reader (ADR-42) little or nothing: the site first checks for a real person, the pictures come
  from scripts, or they load while the page is scrolled.
- **Decision:** the desktop app is a browser already, so the shell opens the page in a window of its own (`electron/browse.cjs`), hidden, scrolls it to
  the end, follows its next pages (30 at most, 5 minutes in all), and hands back the pages, the site's cookies and the window's user agent.
  gallery-dl then runs the same step with that in a file (`extractor.page.saved`), so names, archive and folders stay the same.
- **When:** the page reader met a check or a `403`, found nothing, or read a page with no next page, since nothing in a page
  says for sure that it loads more (`needsBrowser` in `parse-line.ts`). Once a run. A check for updates asks for it only when reading failed.
- **A check is passed by the person, never by us, and in their own browser.** The window is never shown: some checks never let it through, however
  often a person passes them (seen with Cloudflare, December 2026), and we don't make it look like another browser. When a run that somebody started
  on this PC meets a check that its cookies don't pass, `server/own-browser.ts` opens the page in the browser chosen for cookies, once a run. With
  Firefox it then looks for a new mark of a passed check in that site's cookies (3 minutes at most), and takes the step again. Chrome's and Edge's
  cookies can't be read like that, so the run ends and says to press **Run again**. A scheduled run, a check for updates and a phone's run open
  nothing and fail with `browserCheck`, which says what to do.
- **What was passed in Firefox counts for the run:** the page reader calls itself by that Firefox's version (`findFirefox`), since a passed check
  counts for one browser only. While Firefox is open its newest cookies are in `cookies.sqlite-wal`, which gallery-dl leaves out (it opens the
  database as `immutable`), so the page reader reads this site's from both, and gives yt-dlp the same cookies and name for the page's video.
- **A page's player is started as a person would** (`play` in `electron/browse.cjs`, `"player"` in `page.js`): most ask for their video only after a
  press. Only a player of 400 × 220 or more counts, in the page or a frame, so a small advertisement on a page of photos is left alone. Noted are
  the first stream list a frame asks for (by its address or its type), else the longest file its player plays, each with the frame's own address, since
  a player's host often gives its video to nothing else. A press can't lead the window away. The run's log says what was found.
  When a player gave a video, the pictures of that read are left out.
- **A page with a player gives no pictures before that** (`hold` in `grabberx_page.py`): they would be the video's poster and those of other videos.
  Signs are a `<video>`, a frame that may go full screen, a part named "player", or a page that calls itself a video. On the PC the window starts the
  player at once, and the pictures are taken only when it gives no video. On the phone the run ends and asks for **Open the site**, but never an
  update, which nobody is there for. **Images** holds nothing back.
- **On the phone** a script can't reach into a frame, where most players are. `androidx.webkit` puts `page.js` in each frame, which answers through a
  message channel. What a page says is checked like what it asks for (`mayAsk`), since any page can write to that channel. A phone has no ffmpeg:
  a stream made of `.ts` pieces is saved as it is, in a file called `.mp4`.
- **The window is kept apart:** its own session (`persist:sites`), sandboxed, no preload, no permissions, no downloads, no sound, and no way to this PC
  or its network by address (`isLocalHost`). One at a time. The file with the cookies is deleted when the run ends.
- **Only in the packaged app:** a run from source has no shell, so it stays at ADR-42.
- **The phone alone** has the same in `PageActivity.kt`: a link that met a check, or gave nothing, has **Open the site** on its page in History.
  The person passes the check there, the window reads the page with the same script (`electron/page/page.js`, an asset of the app), and a
  new run takes the file (`Store.browsedOf`), which is deleted when that run ends. It is always on the screen, never opened by itself, and
  keeps Android's own user agent. Android doesn't tell a cookie's domain, so the site's cookies go to its host and what is under it.
  A site can still refuse the pictures to gallery-dl, whose requests don't look like that window's; nothing is done against that.

### ADR-44: Single files from links share one folder, Singles

- **Context:** a link to a website without profiles makes a folder of its own, so one video took an account's place in the Library.
- **Decision:** a link that gives **exactly one file** goes to the account folder `Singles`. Two or more keep their own folder. A post of X,
  Instagram, TikTok, Pixiv, Reddit or Bluesky always goes to its account's folder, even when it is the first file of it, and so does anything in a
  folder the user named (`mayBeSingle` in `packages/shared/src/lib/singles.ts`).
- **After the download, not before:** nobody knows how many files a link gives until it has given them. The run saves into its own folder as ever;
  when it ends well, and before that is told (`moveSingle` in `run-queue.ts`), `settleSingle` (`server/singles.ts`) moves the file, its notes, its archive
  entries, favorites, resume point, albums and run records, and the empty folder goes to the Recycle Bin through `account-removal.ts`.
  The archive is written first: an entry too many does no harm while the file is still in its old folder. One move at a time (`line`).
- **The same link again** is sent to Singles from the start (`isKnownSingle` in `resolveDownloadFolder`), whose archive knows the file. Which link gave
  which file is in `singles.json` in the state folder, as run records are pruned. The websites shown come from it too.
- **Singles has no account:** `readFolderSource` says so, `buildUpdateSpec` refuses it (`holdsSingles`), and Update all, the schedule and the check for updates leave it
  out. It can't be renamed. If a folder of that name was an account's before, nothing is ever moved there.
- **Tidy up** (Library) does the same for folders from before. It shows the list and moves nothing until that is agreed to. Copies on Google
  Drive stay where they are; the moved file is uploaded again if Singles is synced.
- **From a phone:** its run is settled the same way once the PC has all of its files (`recordPhoneRun`), and the phone moves its own copy after it
  (`movedToSingles`).
- **Its page is grouped by website**, on the PC and the phone: `accountSections` takes the website of each file and makes one section for each, by the
  host's name alone, and one last section for the files nobody knows it of, such as those the user added. The tiles are those of any other account.
  Until 1.2.18 each tile had its title and website drawn over it, and a filter chose one website; the sections do both.
- **The phone** gets the websites with the library as `websites` of that one account (`OfflineIndexAccount`). They are kept with the list, so they are
  there away from the PC too. An older PC sends none, and Singles is then grouped by month as any other account.

### ADR-45: The user's own photos and videos in the library

- **Context:** the library held only what grabberX downloaded. People have photos and videos of an account, or of their own, from elsewhere.
- **Decision:** a folder the user makes is an ordinary account folder, with an empty `archive.sqlite3`, and is marked `own` in `gallery.json`. It may be
  linked to an account, which is then its `FolderSource` as if a run had said so. Files can be added to any folder, Singles too
  (`server/own-files.ts`).
- **Nothing is written to the archive for an added file.** The archive says which posts were downloaded, and an update stops at the newest of them
  (`stopPoint`): an entry for a file nobody knows the post of could hide posts. So an added file never starts, stops or shortens an update.
  The price is that the first update of a linked folder reads the whole account and can save a picture a second time under its post's name.
  Duplicates finds those.
- **One folder for one account:** `accountIdentity` makes one name of `alice`, `@Alice` and any link to it, and `createOwnFolder` compares it with every
  folder's settled source and with the downloads that wait.
- **A folder without an account** (`holdsNoAccount`) is left out by Update all, the schedule and the check, as Singles is. A download never goes there by
  itself: an account of the same name gets another folder. If the user names that folder for a download, that is their choice.
- **Names:** a name is kept, but for what the gallery can't show (`%`) and Windows refuses. A camera's `20231104_153000.jpg` becomes `IMG_20231104_153000.jpg`,
  since `<digits>_<number>` is how X's files are named and would give it a post and a date it doesn't have.
- **Dates:** the gallery reads a file's date from its name or its modified time. A browser's copy has neither, so `server/media-date.ts` reads EXIF or
  the video's `mvhd`, else takes the time the browser gives, and sets it as the file's modified time.
- **Way in:** `POST /api/library/files` takes one file in parts of 8 MB (Next cuts a longer body at 10 MB), kept as `own-<id>.part` in the workers' part folder
  and renamed when whole. The hash is compared only with files of the same size. A folder with a download can't take files, because Stop deletes
  unfinished files. The last answer can get lost, so the PC remembers which transfers ended and says so again. The gateway doesn't forward the route.
- **From a phone:** the gateway has a route of its own, `POST /m/api/own/file`, which takes the same parts behind the switch `canAddFiles` and calls the same
  `receiveOwnFile`. The folder is made with the action `own.create` and taken back with `own.discard`, which refuses any folder that
  phone didn't make since the app started. Both apps send with one loop (`packages/shared/src/lib/own-upload.ts`): after a cut it asks what the PC has and goes on from there.
  The phone sends 2 MB at a time, so a slow line loses little, waits up to ten minutes for a PC that went away, and keeps nothing to send later.
- **The phone's picker** is `expo-document-picker` (Android's file picker). Android's photo picker, and `expo-image-picker` with it, gives a made-up name and no
  date, and copies each video into the app first. It needs no permission. Parts are read through the file's `content://` address with
  `expo-file-system`; a file that another app keeps in the cloud may not allow that, and is then passed over with the reason.
- **Undone:** a folder that was made for files of which none arrived is taken back with `removeEmptiedFolder`.
- **Revisit if:** files should wait on the phone for a PC that is away, or an added file should be matched to its post.

### ADR-46: TikTok as a site of its own, and stories

- **Context:** a TikTok account was a pasted link under "Other URL". Its folder was `tiktok.com__alice`, it had no filter, no hint, no count and no
  place among the sites. Stories could not be downloaded at all, and they are gone after a day.
- **Decision, TikTok:** `tiktok` is a `SiteId`. A new account is saved as `alice`, like any other, or as `alice_tiktok` when another site's account has
  that name. One pasted video goes beside its account's files.
- **What was there stays where it is.** `modernSpec` (`packages/shared/src/lib/tiktok.ts`) reads a recorded `url` download of a TikTok profile as one of the account, in the
  folder it always had, wherever records are read: the PC's runs, `gallery.json`, the phone's jobs and accounts. Nothing on the disk is moved or
  rewritten. `resolveDownloadFolder` looks for `tiktok.com__alice` and `m.tiktok.com__alice` before it makes `alice`, so an account is never split over two folders. Rename in the
  Library gives such a folder the plain name, and everything follows it.
- **Rejected:** renaming the old folders by itself. It would move files that Google Drive, kept copies and other programs know by their path,
  without being asked.
- **Decision, stories:** `JobSpec.content` says what a download takes: `posts`, `stories`, `highlights`. Without it, that is the posts, so every older record
  means what it did. Each kind is a step of its own, stories first because they go away. `stories.ts` has the rules.
- **Stories never touch what an update of the posts goes by.** They have a prefix of their own in the archive (`instagramstory_`, `tiktokstory_`): the newest
  story is newer than the newest post, and an update that stopped at it would miss the posts between. A run of stories alone sets no
  checkpoint (`newestPostId`), and gives the account neither "up to date" nor "failed". Their listing has no early stop. Dates are asked of each
  story with `--filter`, since `--date-after` goes by a whole highlight's date.
- **They fail softly.** Instagram shows stories only to someone who is signed in. When they can't be read, the posts are still downloaded, `Run.storyError` keeps
  why, and the run and the account say so. Stories alone fail as any download does. TikTok's reader names a story it couldn't read and still ends with 0, so
  in a story step any error line counts, on the PC, in a check and on the phone.
- **Where they go:** `<account>/Stories/` in every layout. A folder tells them from posts without a record, for the gallery, a phone and Explorer alike. An album
  of Instagram or TikTok that has any opens on its posts, with **Posts**, **All** and **Stories** to choose from (`storyViewOf`). Highlights count as
  stories there. An album of stories alone hides nothing.
- **Updates** take what was set for the account in **Update settings** (`take` in `gallery.json`, with its time). It stands above **Stories in
  updates**, and a download started later with other choices is the newer word (`takeAfter`). **Update once** writes the usual choice into the run
  (`ownContent`, `ownMedia`), so nothing after it changes. A limit can be kept too (`take.limit`); it narrows every later update and leaves the
  stop at stored posts as it was. `update-take.ts` has the rules, for both apps.
- **Without such a choice** they take the stories an account's downloads took (**Stories in updates**: As downloaded, Always, Never). The newest download of its posts decides, with the
  stories downloaded by themselves since (`chosenContent`, on the PC and the phone). An update writes down in `JobSpec.ownContent` what was chosen where the
  setting made it take something else, so going back to As downloaded gives every account its own choice again.
- **When stories are looked at** is kept apart from the posts (`AccountCheck.storiesAt`, `storiesTriedAt`). A scheduled pass reads them when the next pass would come more
  than a day after the last look (`isStoryDue`), however rarely the account posts. Those looks are part of the day's planned requests (`scaleFor`): the posts of
  other accounts are asked for less often to make room, and past that the accounts that waited longest go first and some stories are missed.
  Highlights stay, so an account of those alone has a time of its own (`highlightsAt`) and the pace of posts (`lookedAt` says which time counts).
- **Other sites:** gallery-dl reads no stories of Facebook or Threads, and of Snapchat only the ones saved on a public profile, never the day's. X, Bluesky, Reddit and Pixiv have none.
- **Two versions at once:** the phone app ends with an error on a site it doesn't know. A phone says what it understands in `x-grabberx-knows`, and the PC with its access
  (`PHONE_KNOWS`). An older phone is told of TikTok accounts as the links it knows (`server/mobile/older-phone.ts`). A newer phone asks an older PC the
  old way, offers no stories there, and holds back its own TikTok and story runs until that PC is updated.
- **TikTok's stories** are asked for in more than one way (`scripts/extractors/grabberx_tiktok.py`), as TikTok answers differently from one time to the next. Its **saved**
  stories are left out: the website doesn't show them, and the ways around that (the private interface of the app, viewers of other people) could put the user's account at risk.
- **Revisit if:** gallery-dl learns to read stories of another site: give its `SiteDef` a `stories` and a `storyUrlFor`.

### ADR-47: Links are followed to the account or post behind them

- **Context:** apps share short links (`vt.tiktok.com`, `instagram.com/share/…`) that name neither the site's account nor the post. They passed for pages of
  an unknown site and made albums of their own. On the PC a post's link typed as an account took everything the account has.
- **Decision:** the PC and the phone each follow such a link before a download starts (`packages/shared/src/lib/open-link.ts`; the asking is `server/open-link.ts` and
  `state/open-link.ts`). The link goes only to its own site, without what tracks who shared it, and an answer
  is followed only while it stays on that site. A post whose address names no account is looked up, by gallery-dl with the user's own sign-in where the page doesn't say, so it goes to its account's album.
  Those requests count like any other (`request-budget.ts`), and an answer is kept for an hour.
- **One post is one post.** A post's link in the Download form turns **Only this post** on, on both apps (`typed-link.ts`). The whole account is taken
  only once that is turned off. In a field that is about accounts, such as **Set account**, a post's link stands for whoever posted it.
- **A link that can't be followed** is said so and downloads nothing. It is never guessed at.
- **Rejected:** telling the site from the link's look alone. The short form carries no name.

### ADR-48: An account is known by its site's permanent number

- **Context:** a username is all that was on record. Its owner can change it, and then somebody else can take it: updates failed, or would have mixed two
  people's posts in one album.
- **Decision:** the number a site gives an account is kept beside the username the first time a download sees it (`accountId` in a run, `id` in the account's `source`).
  `account-id.ts` has the rules for each site. Nobody has to do anything for the albums that are here: the next update fills it in.

| Site | Kept | Finds a renamed account | Stops when the username is someone else's |
| --- | --- | --- | --- |
| X, Instagram | the user's number | yes | yes |
| Bluesky | the DID | yes | yes |
| TikTok, Reddit | the user's number | no, their pages can't be asked for by it | yes |
| Pixiv | nothing more: the account is the number already | - | - |
| Other URL | nothing: grabberX doesn't know the site | - | - |

- **It says so, and saves nothing,** when a username belongs to another number by now (`otherAccount`, health `reused`). **Set account** (ADR-49) goes on from there.
- **The album's folder never changes its name** when the account does.
- **How it is read:** a `--post-filter` that prints the number once and ends the run before the first file of somebody else. It isn't part of the command a
  run shows.

### ADR-49: The user says whose an album is, and albums show their site

- **Context:** an album beside its namesake is called `claude_instagram`. That name was read as a username. Older albums may have no account on record at all.
- **Evidence first.** Runs, what was settled before and the archive decide (`folder-source.ts`). A folder's name is read as an account's only where nothing contradicts it, and
  its site's ending is taken off only while the album of the plain name is there too, which is why it got the ending.
- **Then it is asked, once.** An album whose account nothing tells has `needsAccount`: **Set account** stands in place of **Update**, in its menu, on its page and in the Updates menu.
  Folders of the user's own files and Singles aren't asked about. It can be set for any other album too, since an account can move.
- **What is set** (`server/set-account.ts`; a phone sends `account.set`, behind "Can delete and rename") is the `source` with its time. It is the user's word: only a download started later for
  that album changes it. One account has one album, however it is written. It is refused while the album is downloading.
- **A new account is read whole once.** What is saved here says nothing about where its update may stop, so a gap is written down for it. With the site's number
  on record that isn't needed: the number tells whether it is the same account.
- **What goes along:** favorites and albums keep their posts when the site changes, a pause grabberX made is taken back, one the user made stays, and
  what earlier runs said of the album's health is forgotten.
- **Names and tags.** Every list shows the site in a few letters (X, IG, TikTok, Bluesky, Pixiv, Reddit, Other), from the record and never from the folder's name. `claude_instagram` is shown as
  **claude** with **IG** only when its account is on record as `claude` (`album-name.ts`). Someone who is really called `claude_instagram` keeps all of it. A search finds both names.
- **No folder is renamed, moved or merged** for this. Drive, kept copies and other programs know them by their path.
- **Two versions at once:** an older PC names no account in its answers, and the phone says that the PC has to be updated.

### ADR-50: LSFG 4 beside LSFG 3.1, chosen by the user

- **Context:** Lossless Scaling now also holds LSFG 4, shaders 401 to 432 of the same `Lossless.dll`. It draws a cleaner picture but is another network, with
  other settings and another cost. People are used to 3.1 and have copies made with it.
- **Decision:** both stay. `lsfgVersion` (`"3.1"` or `"4"`) is a setting beside `engine: "lsfg"`, on the PC and on the phone. It is `"3.1"` until the user
  chooses, so nothing changes for anybody by updating, and 3.1 is not on its way out.
- **What 4 has:** flow scale (**Motion detail**), as 3.1. One set of weights, so no **Performance mode**: `lsfgQuality` gives none and neither app shows the switch. What was
  set for 3.1 is kept for the way back. On a phone 4 measures motion on half the picture unless set otherwise, and steps down by measuring on less (`lsfgTier`).
- **Never one under the other's name:**
  - The helper lists the versions in a DLL (`--versions`). One that isn't there is said beside the choice, and `describeSmooth` refuses it.
  - Between phone and PC, 4 is a method of its own (`lsfg4`), not a field beside `lsfg`. An older PC refuses a method it doesn't know, but would skip an unknown field and send 3.1.
  - `GET /m/api/smooth/lsfg` without `?version=` is 3.1's, for phones from before. Its answer names the version. An older PC's doesn't, so the phone asks for an update of the PC.
  - Until a phone has the shaders of the version chosen, open-svpflow smooths, as it did for 3.1, and the setting says so.
- **What is kept is kept apart:** the key of a saved copy names the version for 4 only, so 3.1's keys are what they were. Shader files are one for each version
  (`lsfg.ts` in `packages/shared`): a new one replaces only its own, on the PC and on the phone, and unpairing deletes all the PC sent.
- **The order of the passes** (`scripts/lsfg/src/plan4.rs`, used by Direct3D, Vulkan and the phone): read from the shaders' slots, coordinates and constants, then
  tried on frames held out of real videos. Swapping the two directions of time costs 7 dB, the motions of one direction 1 to 2, the inputs of the mask for still parts 4.
  Four things the shaders don't tell were taken as facts from lsfg-vk 2.1.0 (CC BY-NC-ND, https://git.lsfg-vk.dev/lsfg-vk), without its code: at most 10
  levels, a second motion on the finest three only, where shader 432 goes, and which motion carries the scores to the next frame. The last is worth under 0.1 dB either way.
- **How it works:** a pyramid of 6 to 10 levels. For each level, from coarse to fine and for both directions of time at once: motion, on the finest three a second motion, and a score of how far to trust each.
  A mask of what stands still is carried from frame to frame. Only the last shader knows where the drawn frame lies, so further frames between the same two are nearly free.
- **Measured** on four camera clips and a test pattern, every second frame held out (mean, full motion detail), RTX 4060 Laptop, 1080p:

  | | Blend | LSFG 3.1 | LSFG 4 |
  | --- | --- | --- | --- |
  | 2x: PSNR, SSIM, VMAF | 28.5, 0.849, 60.8 | 31.2, 0.921, 79.8 | 31.7, 0.930, 81.9 |
  | 4x: PSNR, SSIM, VMAF | 26.0, 0.799, 42.5 | 28.8, 0.875, 63.1 | 28.9, 0.887, 61.9 |
  | Card time for each source frame, and each frame drawn | | 1.4 ms + 2.3 ms | 5.0 ms + 0.8 ms |
  | 6.4 s of 30 fps video at 2x, 4x, 8x | | 0.68, 1.38, 2.57 s | 0.82, 1.32, 2.05 s |

  So 4 costs more at 2x and less from 4x on. At 4x its VMAF is a little lower on two clips of crowds and water.
  Its textures take 75 MB at 1080p against 67 MB for 3.1, and at the phone's defaults 38 MB against 42 MB.
- **Consequences:** the same limits as ADR-25. One texture bound to two outputs of a pass makes Direct3D drop them all, so outputs nobody reads get a texture each; a test
  of the plan guards this. Not measured on a phone yet: the tiers and the phone's default are set from the PC's numbers.
- **Revisit if:** a phone shows that half the picture is too much or too little, or a Lossless Scaling update changes the shaders.

### ADR-51: grabberX lists TikTok's posts itself

- **Context:** gallery-dl reads a TikTok account's whole list before its first post, whatever would stop the download, and ends with 0 when a page of the list or a
  post couldn't be read (`postmortems/2026-12-27-tiktok-posts-passed-over.md`). Its own limit, `tiktok-range`, needs to know beforehand how many posts are new.
- **Decision:** the steps for an account's posts go through `scripts/extractors/grabberx_tiktok.py` (`tiktokListing` in `command.ts`), in downloads, checks and scheduled
  updates, on the PC and the phone. It asks with gallery-dl's own request and lets gallery-dl read the posts and files. Only the order is its own: a page, its posts, the next page.
- **Where it stops:** at `gx-since`, the point `stopPoint` gives. A post is new when its number is above that, or when it came out later (planned ahead). The list goes by the
  day a post came out, and each next page begins below the last post of the one before, so it ends once that is older than the point. Old posts the user keeps on top are passed over.
  A first download has no such point and reads to the end. A post on top of the list is taken when its day comes, or "stop when caught up" and "newest N" would end at it.
  The reader says `The list reached its stop` when a post at or below that point was listed, other than one on top, which nothing else can see: it never hands that post over.
  `Every post was looked at` says that the list was seen as far as it had to be, to its stop or to an end the reader believes. The phone goes by them.
- **An end that comes too soon.** TikTok can say without any error that there is nothing more. So an update has to have reached its stop, and a download without one has to have
  seen as many posts as the profile counts. Else it fails, or, where the last page had posts and there was no stop to reach, it ends well with a newest post of `0`:
  nothing is certain below what it saved. `stopPoint` lets no "stop when caught up" run take the place of such a one.
  But the post to stop at can be deleted, and a profile counts posts that nobody is shown. So the place where the list ended is noted in the archive (`Ends`), for each kind of
  download by itself, and is believed at the third look, each 20 hours or more after the one before, if no list got further down meanwhile. It may move up: some accounts delete
  their oldest posts as they go. After that a new end there is a doubt again, and no failure.
- **Looks are cheap.** Only a download that had seen to all posts above the doubtful end notes down which those are. Until the next look is due an update stops at them, which is
  one page. A look reads the list to its end, and opens only posts that are new or at that end and below it. The reader sees to this itself, whatever point it is given to stop at,
  and leaves out "stop when caught up" for it, so it holds for the phone too. "Check for updates" makes no looks, since it works on a copy of the archive and couldn't note them down.
- **How far a download got** is what it says itself: the newest post that was listed (`newestPostId`), of several lists the oldest such. The newest saved post says too
  little where only photos are taken, and too much where several downloads at once each saw a list of their own.
- **What couldn't be had** is an entry in the account's archive, `tiktokmissed_<post>_<images or videos>_<tries>_<when>_<signed in>`. The next two updates try it again, then one after a
  day, after three, then once a week, and from the tenth try once a month, or at once when someone signed in since. An update goes on with them until ten failed, or three
  in a row gave no answer. A download limited to the newest files or to dates tries none. Photos and videos have a note each, since they can be two downloads and one of them
  can't speak for the other. In the archive the note goes wherever the account goes: a rename, a delete and its Undo, the phone. A phone names such posts in its log, and
  `recordPhoneRun` notes them down on the PC, where a count of tries that is there already stays.
- **What fails a download,** so that the next one reads on below what was saved: a page of the list that is empty, broken or refused in proper words (`statusCode` without posts, which
  gallery-dl takes for the end), also when gallery-dl lists in its own way; five posts in a row, or more than ten in all, that give no answer; and a note that can't be written.
  "This post isn't available" is an answer and doesn't count. A post that was noted has its own turn before the list and is passed over in it, so thirty posts in a row that never open
  hold up six downloads.
- **A file that couldn't be downloaded** still fails the download, as on every site. When the reader got to the end all the same and noted it down, it says so, and the run keeps
  `sawAll`: the next update stops where it would after one that is done, and the steps after it, such as stories, are taken.
- **Several downloads at once** each take the posts whose number falls to them (`gx-share`), so none opens another's posts and none depends on what another saw. "Newest N" counts
  files, so one process does that alone.
- **Another gallery-dl:** where its insides differ, the reader lets it list as it does and still chooses the posts, notes and shares. Without the reader the plain command works as before.
- **Rejected:** `tiktok-range` in growing steps, which asks for the first pages again each time. Failing a download for every post that can't be read: one that is only for
  adults, or was taken down, would have every later update read the account down to it.
- **Not tried** against the real TikTok. The order of its list, by the day a post came out, is gallery-dl's own assumption: its cursor goes by it.
- **Revisit if:** gallery-dl hands posts on page by page, or TikTok's list gets another order.

### ADR-52: The phone knows how far down an account it has everything

- **Context:** the phone's updates of an account the PC doesn't plan had no post to stop at, only "stop after 20 files in a row that are here", for photos and for videos.
  With fewer than 20 videos they read the whole list. So did every update after one that was cut off, or that had one file the site didn't give, for as long as it didn't
  (`postmortems/2026-12-27-phone-updates-reread-accounts.md`). The PC knows better from its run history (`stopPoint`), but forgets how far a cut-off run came as well.
- **Decision:** a download on the phone writes down how far it gets while it goes. `phoneJob` (`packages/shared/src/lib/phone-downloads.ts`) makes the next one from that. Four parts:
  - `grabberx_walk.py` watches gallery-dl and tells **facts** of each step: the newest and oldest post listed, a place in the list to go on from, posts with a file that failed, and
    whether the list was read to its end. It goes before gallery-dl's own arguments as `--grabberx <order>`.
  - Kotlin keeps them with the job and in the `walks` table (by folder and by what was asked for), and understands none of it.
  - `phone-walk.ts` says what they mean, a **cover**: everything is here up to one post, but for **holes** (what a cut-off run never came to) and **missed** posts.
  - `PhoneWorld` (`packages/shared/testing`) plays both sides against made-up accounts.
- **An update's steps** are: what is newer than the cover, each hole, posts whose files are missing, and the stories.
- **A hole is read from the place where the run ended.** gallery-dl can begin X's and Instagram's lists in the middle; on Bluesky, Reddit and Fapello `Walk.place` puts the place into
  the first request. Such a place is only believed when the first post it gives was seen by the run before: sites forget them, and answer with nothing, with the top or with something
  further down. Then, and on TikTok, the list is read from the top to the last complete post.
- **The end of a list is doubted.** gallery-dl takes any page without posts for the end, also one a site gives when it has had enough of being asked. Three guards:
  - *Each page* goes through `Walk.ask`. One without posts is asked for twice more, after 2 and 10 seconds. If the site named an error, or gave no list at all, even once in between, the run fails.
  - *A list that ends above a post that was there before* (`stop`, or the end of a hole) fails the run, so the PC keeps its gap and the next update looks again. The same goes for a list without
    any post where the phone has files of the account.
  - *A list that ends with an empty page* and nothing against it, which is how X, Bluesky and Fapello always end, lets the run end well, and the end stays a hole. Later updates look at it
    twice more, which costs up to 4 pages each time.
  - Both kinds are believed once the list ended at the same post in three looks, each 20 hours or more after the last (`Walk.doubt`). Several looks in a row can all fall into one bad hour.
    An end further up than the last counts as the same, because an account may let go of its oldest posts all the time; one further down starts the looks anew.
    TikTok's own reader has the same rule for the lists it reads (ADR-51), and says when it is done; a list it doesn't call finished isn't.
  - What such a look finds counts as missing whatever the PC's point says, as the PC may have that point from the very download that was cut short. For the same reason a phone's download
    that met no file at all is no base for the PC's updates (`stop-point.ts`).
- **On TikTok the phone goes by that reader.** It keeps its doubts of the list's end and the posts that failed in the account's archive, which the PC's archive is added to, so the phone keeps neither
  a second time: its update is one step, with the newest post of the list's first page as the next point to stop at. Where it has no such point it gives 0, as the PC does. Without any the reader
  would take the update for a wish to have the whole account read. A download with a file that failed ends as failed, as on the other sites.
- **A file that fails holds nothing up.** Its post is noted and asked for by its own address: by the next two updates, then after a day, after three, and then once a week, ten posts
  in an update at most. After ten tries, or when the site said on three days that it isn't there, nobody waits for it any more. The same waits as TikTok's reader has (ADR-51).
  Until then the run ends as failed, with words of its own, because the PC would take a run that ended well for a complete account.
- **No clock is trusted but the site's.** On Bluesky a post has the time its poster's device says. One dated ahead counts for nothing in how far the phone is, or updates would stop above every
  post until that day. "Now" is the `Date` of the site's answers. TikTok's list begins at it too: gallery-dl asks for what is older than
  the phone's own time, so with a clock that is behind, the newest posts were never listed. The log of a run says how far the phone's clock is off, at the site's first answer, whenever it
  moves, and at the end, also of a run that is stopped. The PC goes by the first such line for when the run began and by the last for when it ended (`phone-sync.ts`).
- **More than 20 files failing in a row** say something of the connection, and nothing of the posts: the facts go back to what they were before the first of them.
- **From before this version**, the cover is the newest file in the phone's archive, but no later than the start of the last download that read the whole account. The archive is read for it once.
  Bluesky's and Reddit's archives say nothing of time, and the phone's clock can be wrong, so there such an account is read whole once.
  A TikTok account with a download that ended well although something failed is read whole once: those versions passed over posts that couldn't be read.
- **The PC's point** counts too, if its plan takes all that the phone's update does. A plan for photos says nothing of the videos.
- **Doubt never moves the cover.** It stays where it was when a post has no known place in the list, when gallery-dl can't be watched, when a list ends too early, and when gallery-dl lists X's photos and videos apart, as it did in November 2026. The phone takes the newest gallery-dl by itself, so that can come back.
- **On the PC,** a phone's download that went on after one of the PC's own began can have left files above posts nobody has. `stopPoint` then goes by where the PC's own ended, and
  `recordPhoneRun` never takes a file for the newest one that is newer than the start of the phone's download.
- **Sites in no known order** (a pasted link) keep the old rule, 20 files in a row for photos and for videos.
- **Measured** with gallery-dl 1.32.23 against a pretend X account of 100 pages, pages asked for before and now: one new photo 107 and 1; after an update of 20 pages that was cut off
  halfway 121 and 13; the update after one with a dead file 102 and 1; going on with a first download cut off at page 60: 101 and 45, on Instagram and Reddit 42. A first download asks for 3 pages more than the account has on the sites that end with an empty page.
- **Known and accepted:** the PC is sent the last 200 KB of a log. Where the clock was set right during a run with a longer one, the first line may be gone, and the start is then corrected by a later one.
- **Known and accepted:** an Instagram post that is pinned while a cut-off run waits, and let go again before the next update, can be missed: it was at the top while the rest was read.
- **Rejected:** a stop at the archive's newest file alone, which is what skipped posts for good before (`postmortems/2026-12-23-updates-skipped-posts.md`); and reading on past the first known
  post for a while, which costs pages in every update and proves nothing.
- **Not tried** on a real phone or against the real sites.
- **Known and accepted:** a site that gives posts, says that these were the last, and is wrong, is believed. So is one that ends an account at the same post in three such looks.
- **Revisit if:** gallery-dl can begin TikTok's list in the middle, or the PC is to go on in the middle too.

### ADR-53: Every download notes its captions down

- **Context:** only posts saved with **Save metadata** could be found by their words, and hardly anyone has it on: it puts a file beside every photo.
- **Decision:** the queue adds a gallery-dl post-processor to each step (`captionStep`) that writes one line for each file, new or skipped, into
  `captions/<run>.jsonl`. When the run ends the lines go into the table `told` of `captions.sqlite3`. It is added in `run-queue.ts` and not in
  `buildCommand`, so the command that is shown and recorded stays the plain one. `saveCaptions` turns it off.
- **Older posts:** **Get captions** (`caption-fill.ts`) reads each account's list with `--no-download` and a throwaway archive, one account at a time. It waits
  for downloads and goes by the site's request budget. An account read to its end is noted in `whole` and not asked again.
- **Consequences:**
  - `told` is the only copy of these captions. Storage doesn't clear it, and it moves with a renamed, split or joined account. Lines are
    taken in before files move, or they would name files that aren't there.
  - gallery-dl can correct a wrong file extension after the line was written, so names are matched to what is on the disk (`nameFinder`).
  - Phones search through `GET /m/api/search`; a phone's own downloads brought no captions before ADR-59, so its uploads make an account unread again.
- **Not tried** against the real sites; the tests use the real gallery-dl with a small site of their own.
- **Revisit if:** gallery-dl changes when it runs the events `prepare-after` and `skip`.

### ADR-54: More like this, with a model on this PC

- **Context:** a difference hash (Duplicates) finds the same photo, not another one of the same place or person.
- **Decision:** DINOv2-small (quantized ONNX, 24 MB, Apache-2.0) in onnxruntime-node (MIT) turns each picture into 384 small numbers. A look compares
  one with all of them, which needs no index at this size. It runs on the CPU in a worker thread, and ends after a minute without work.
- **Why this model:** it says what a picture looks like without any words or labels, and is small. No picture leaves the PC.
- **Consequences:**
  - The installer carries `resources\similar` (55 MB on disk). It lies outside `server.asar`, as a worker's script and native libraries must be plain files.
  - Nothing is read before the first use. After that each use reads only what is new or changed. An answer waits up to 2 s to know whether there is anything new, or the page would always say it is still looking.
  - The looks are in `similar.sqlite3`, by account, path and version. They follow a rename and can be cleared in Storage.
- **Measured:** 98, 50 and 30 ms a picture with 1, 2 and 4 threads, so 20,000 pictures take about 10 to 17 minutes once.
- **Not measured:** the least likeness (0.4) was tried only on drawn pictures, not on a real library.
- **Revisit if:** results near the end of the list have nothing in common with the file, or a library is so large that a comparison takes over a second.

### ADR-55: What was seen is kept by post

- **Context:** only the time an account was last opened was kept, so a page with the news of all accounts could not let go of single posts.
- **Decision:** `gallery.json` holds, beside `seenAt`, the time each post was seen (`seenPosts`), only for posts with a file added after `seenAt`. A post is new while
  a file of it came after both. Marking an account clears its single marks.
- **Seen** is what the user opened, made a favorite or marked. Scrolling past a post says nothing: people scroll to look for something, and lost what they hadn't looked at.
- **Phones** read `GET /m/api/new` and send `posts.seen`, `posts.allSeen` and `posts.undoAllSeen` (with "Can change favorites"). What was seen while away waits on the phone.
- **Consequences:** a time is kept and not a yes, so a post that gets another file is new again.
- **Not seen** on a real phone.

### ADR-56: Material 3 Expressive replaces Material 3 on the phone

- **Context:** Google made most parts of Expressive stable in November 2026 (Compose Material 3 1.5.0). The phone's Material look was the plain one.
- **Decision:** one Material look, now Expressive, under the same saved value (`material`), so phones that had it get it by themselves. The controls stay the app's own,
  drawn in React Native with Reanimated: Compose's would need a second copy of every control's state and couldn't be mixed into the lists. Sizes, shapes and springs are Google's tokens (`core/expressive.ts`).
- **Native** are only the loading shape and the wavy line (`ExpressiveViews.kt` in the `system` module). A path that changes in every frame would otherwise go through React's
  layout, at the moment the app is busiest. An app without them shows Android's spinner and a straight bar.
- **Update** became a split button, and left the top bar of an account's page, where the name now comes on scrolling.
- **Consequences:** corners, opacity and transforms are all that is animated, so no width squeezes a neighbour as in Google's standard button groups. The shapes of the loader come from
  formulas close to Google's, not from its library.
- **Revisit if:** Google's loading indicator leaves its experimental state with other shapes.

### ADR-57: RIFE, a neural network that draws while a video plays

- **Context:** open-svpflow moves blocks, and breaks up where things move far. LSFG needs the user's own Lossless Scaling. A free third engine had to work on the PC and the phone, at any frame
  rate, with nothing made beforehand. The first RIFE (ADR-24) made a whole video before it played, on NVIDIA cards only, after a download of 5.6 GB.
- **Decision:** RIFE 4.22 lite (MIT, weights too) on ncnn (BSD-3) and Vulkan, beside the other two (`rife4` in the settings, **RIFE** on screen). Network and weights are inside the program and the
  library, about 15 MB each. Nothing is fetched while the app runs. `scripts/neural` has it: C++ for the network, Rust for the pipes and the phone.
- **Why not IFRNet-S,** the other one tried (RTX 4060 Laptop, 1080p): 55 ms a frame against about 34. Its weights are for the halfway point or eighths, where RIFE takes any moment. It ends in a correction drawn
  at full size, so it can't look for motion in a small picture and still draw a sharp frame.
- **Motion is looked for in a small picture, the frame is drawn in full** (`warp.cpp`, `card.rs`): the network gets both frames scaled down, and the motion it finds moves the pixels of the whole frames. So a
  lighter setting costs no sharpness, and a change of it opens nothing: the programs and weights are the same.
  - **PC:** a video being watched starts at the largest size that keeps up, measured on the spot, and goes down when it falls behind (`--live`, `pace.rs`). A file nobody waits for is made at the full detail.
  - **Phone:** 432, 360, 288 and 224 pixels, moved between by the `ThermalGovernor` and `Pacing` of ADR-23. A file is made at the first of them.
  - **Motion detail** sets the largest. A copy kept while it played can have been made with less than its name allows; asking for the same settings plays that copy.
- **On the phone** it shares pictures with OpenGL as LSFG does, through the same `VulkanShaderProgram.kt` (`FrameMaker` is what the two engines have in common). A thread of the library does the work (`line.rs`), so the
  player's thread waits 40 ms at most. The network runs in three to twelve pieces, fewer for a smaller picture, with a short rest after each, on a queue of low priority, and begins at the size the card was measured to
  manage. A frame has two source frames' time to be drawn. When even 224 is too much the video plays as it is, smoothing is tried again later, and the viewer says so (`SmoothTrouble`). The pieces are there because a phone draws its
  screen with the same card, and stood still otherwise (post-mortem of 2027-01-01). Engines aren't kept for the next player: that crashed (post-mortem of 2026-12-27). The driver's compiled programs are kept in the cache folder instead.
- **ncnn's `MemoryData` is replaced** (`constant.cpp`): it copied the same constants again for every frame, into memory another frame could still be reading. Vulkan's validation showed it.
- **Measured** on the PC (RTX 4060 Laptop). Time to draw a frame of 1080p, by detail: 1080 34 ms, 720 14, 540 9, 360 4, 288 3. Live, 24 fps to 60: 1080p at detail 540, 720p at 720; to 120 both at 432.
  - Every other frame left out and drawn again, brightness PSNR: two frames mixed / open-svpflow Balanced / RIFE at 1080, 720, 540.
    A crowd: 24.3 / 28.5 / 28.5, 27.0, 25.5 dB. A camera moving past trees: 21.0 / 25.2 / 27.6, 26.7, 25.7 dB. Two of three left out of a talking head at 720p: 37.4 / 43.0 / 43.6 at 720, 43.5 at 540, 42.0 at 288.
  - So it is better where much moves far, the same or worse on fine detail that moves a little, and at the detail a weak card can afford it can be worse than open-svpflow. That is why open-svpflow stays the standard.
- **On a phone** with an Adreno 750 it is too slow for real time: 42 to 57 ms for a new frame at 224, where a video of 30 fps leaves 33 ([issue #95](https://github.com/D9theCoder/grabberX/issues/95)). Heat isn't measured. The phone's drawing gave the PC's frames within 0.05 dB on the PC's card.
- **Consequences:** building needs CMake too. ncnn has every layer but the network's left out; a network with others needs them in `LAYERS` (`build.mjs`). Another network or other weights need another `RIFE_MODEL`, or old
  copies pass for new ones. A cut inside one scene isn't noticed and is drawn over, as with LSFG.
- **Revisit if:** a phone can't hold even the smallest size at 60 fps, or a lighter network with an MIT licence takes any moment.

### ADR-58: The phone checks for updates by itself

- **Context:** away from the PC the phone could update accounts (ADR-36), but only the PC could say which had something new.
- **Decision:** Check for updates runs where updates run (`useUpdatesHere`). On the phone it asks every account it knows but the paused ones, one after another, with the update's own
  steps (`phoneCheckSteps`), and leaves out posts whose files failed before.
- **It downloads nothing and changes nothing:** `checkArgv` (`AccountCheck.kt`) adds `--no-download` and points the archive and the folder to a scratch place, as gallery-dl notes each file down as if it had
  been saved. It refuses arguments it can't change so. How far the walk got (ADR-52) is thrown away. A check is no job: nothing of it is in History, and no notice says that it failed.
- **In line with the downloads:** it goes in the same service and on the same thread. A download that is queued goes first; the account that was being asked keeps its place. The book (`CheckBook.kt`, `check.json`) goes on
  after Android closed the app, for up to 12 hours.
- **Limits** are the PC's: 100 files or three minutes an account. A site that says "later" is left alone while other sites are asked, and given up after three times. The PC's lease on a site holds here too.
- **What the answers mean** is decided in `core/phone-check.ts`, in the words of the PC. Pixiv, a site without a sign-in and an account nobody knows are said without asking.
- **Two checks never mix:** `checkToShow` shows the one that goes on, and otherwise the later one. An account's result goes as soon as an update of it is queued on the phone, or its archive on the PC changed (`stamp`).
- **Consequences:** a check on the phone keeps no pace over days as ADR-32 does on the PC, and pauses no account that is gone.
- **Not seen** on a real phone.

### ADR-59: The phone keeps a copy of every caption

- **Context:** search by caption and Details asked the PC, so both were empty away from it. The phone's own downloads noted nothing down, and their captions were lost for good.
- **Decision:** the phone keeps one file an account (`documents/captions/`). `GET /m/api/phone/captions` lists the accounts with a mark that changes when their captions do, and with `?account=` gives all of one. At most every
  five minutes the phone reads the accounts whose mark changed.
- **Its own downloads** run with the PC's `captionStep` and note into `captions/<job>.jsonl` in the app's private folder. Once a run is over the lines go into the account's `own-` file, and `POST /m/api/phone/captions` tells the PC,
  which says no until the account's folder is there. The PC takes them in as if a run of its own had noted them.
- **Search** goes by the PC's rules on this copy (`core/captions.ts`), and only when the PC can't answer. The two know the same, so an answer changes nothing the person saw.
- **An older PC** answers 404: the phone keeps what it noted down and tells it after an update.
- **Consequences:** the first copy of a big library is some tens of MB. It is read only when a caption is asked for. Unpairing deletes it.
- **Not seen** on a real phone.

### ADR-60: A phone away from its PC queues what it changes

- **Context:** away from the PC everything but favorites was greyed out with "Can't reach your PC.".
- **Decision:** a change waits on the phone (`pc-queue.json`, `core/pc-queue.ts`) and is laid over what the PC said last, so it shows at once and no list from the PC undoes it. When the PC answers, the changes go one by one to
  `POST /m/api/phone/change`, in the order they were made. Favorites keep their own queue, where the later press counts.
- **Clashes:** each change says what the phone last saw of what it changes. The PC (`server/mobile/queued.ts`) compares that with what it has now and answers one of four:
  - `done`: it is so now, by this change or already.
  - `later`: something is downloading into the folder or moving it. The phone asks again with the next refresh.
  - `ask`: the PC changed it too. The answer holds the change made anew against what is there now, which the phone sends once the person says yes. If it changes once more, the PC asks once more.
  - `no`: it can't be done, with the reason.
- **What clashes:** an automatic updates switch never does, as it has two places only. A setting does when the PC's own value isn't the one the phone saw. An album's account does when the PC has another by now.
- **Only once:** the PC keeps what became of each change by its id (`phone-changes.json`). A phone that didn't hear the answer asks again by the same id.
- **Rename:** everything on the phone goes by the old folder name until the PC has renamed it, as ids, kept files and marks hold it; only the name shown changes. Then the phone's own files move along (`followRename`), as they now do
  after any rename. The PC remembers renames for 60 days, so a file or run that a phone still sends under the old name goes to the new folder and doesn't bring the old one back (`nameNow`).
- **Split** goes by the PC's own names for the new folders, as the phone can't know what is free. It waits until the phone has sent its files of that folder. If the folder holds other sites by then, the PC asks.
- **Delete:** a file goes only while its size and time are the ones the phone saw; the others stay until the person says yes to them. A folder goes only while it holds the very files the phone saw (`filesStamp`). All of it goes to the
  PC's Recycle Bin, or not at all. The phone's own copies go only after the PC's have. What only the phone has goes at once, for good, as before.
- **A folder to be deleted** gets none of the phone's files first, and downloading it again on the phone takes the delete back.
- **Permissions** are checked by the PC when it takes the change in. Away, the phone goes by what it was allowed last (`prefs.mayDo`), so it doesn't offer what would be refused.
- **An older PC** answers 404. The changes wait until it is updated, and **Waiting changes** says so.
- **Settings of the PC** show away from it as it told them last (`pc-settings.json`). They were hidden before, as nothing could be changed.
- **Waiting changes** (Settings, Phone, and the Library's menu) lists them with a way to cancel each. What the PC asks about is said on the Library too.
- **Not seen** on a real phone.

### ADR-61: Photos and videos added away from the PC wait in the app

- **Context:** New folder and Add files (ADR-45) read what was picked where it is, and Android's leave to read it ends with the app.
- **Decision:** away from the PC the files are copied into the app (`documents/outbox/`, `core/outbox.ts`) and listed in `outbox.json`. They stand in the library at once, as this phone's own files do. After the queued changes (ADR-60) went to the PC,
  a new folder is made with `own.create` and the files go through `POST /m/api/own/file`, one after another.
- **Cut off:** each file has its transfer's id from the start. The PC says how much of it there is, so a big one goes on where it was, also after a restart of the phone. A half file is kept on the PC for a day; after that it starts again.
- **Room:** 500 MB stay free on the phone. With less the sheet says to add them while the PC is there.
- **Clashes:** a folder that came to the PC by the same name meanwhile is asked about before anything goes into it. The same photo is never added twice, as the PC compares the bytes. A folder that was renamed gets the files under its new name (`nameNow`).
- **Only while the app runs** or goes on in the background: with it closed, they wait for the next time it is opened.
- **Not seen** on a real phone.

### ADR-62: The phone keeps the schedule while its PC is away

- **Context:** updates on a schedule, notifications of new posts and most widget pictures stopped when the PC was off or out of reach. **New** left out what the phone had downloaded itself.
- **Decision:** the phone plans one job of Android's for the next time of the PC's own schedule, as the PC told it last (`core/away-schedule.ts`). When it starts, the phone asks the PC first. If the PC answers, the phone does nothing, as the PC keeps
  its schedule itself. Off until the person turns it on, on Wi-Fi or on any network.
- **In the job:** Android lets no service start with the app closed, so `AwayWork.kt` downloads in the job itself, about nine minutes at a time. What is left goes on in another one about 15 minutes later. The app's JavaScript only decides and
  puts things in line.
- **How many:** at most 30 accounts a pass, those that waited longest first, and none within six hours of the last time. The phone can't count what a site still allows, as the PC does.
- **Skipped:** paused accounts, sites the phone isn't signed in to, and Pixiv.
- **Notifications:** one for a whole pass, by the choices that are there already. With only **Tell me about new posts** on, the phone checks and downloads nothing.
- **New:** posts the phone downloaded are new until they are seen. One seen before the PC had it is told to the PC once it does, as the PC takes a post that comes in later than it was seen for new (`core/new-posts.ts`).
- **Widget:** each picture also has its address on Google Drive, read by the app's own provider, which opens the encrypted ones. The PC goes first. Drive gets about six of the ten seconds a widget has.
- **Consequences:** Android decides the exact moment, and gives an app that is seldom opened less time. A big library takes several passes.
- **Not seen** on a real phone.

### ADR-63: The phone keeps what the PC compared

- **Context:** Duplicates and More like this were greyed out without the PC, as only it reads every picture.
- **Decision:** the phone keeps the PC's answers and never looks at the pictures itself.
- **More like this:** `GET /m/api/phone/looks` lists the accounts whose pictures were compared, each with a mark that changes when they do. With `?account=` it gives the paths and the 384 numbers of each picture in one file
  (`packages/shared/src/lib/looks-file.ts`). About every half hour, and never over mobile data, the phone reads the accounts whose mark changed (`documents/looks/`). Away from the PC it compares by the PC's own rules (`core/looks.ts`).
- **Kept up:** asking for the marks also has the PC look at pictures that are new, but only once someone has used More like this, as before.
- **Duplicates:** the last finished scan is kept. Files that are gone or have another size by now are left out first, as deleting the others could take the last copy. A delete is a queued change (ADR-60), so the PC compares size and time once more.
- **An older PC** answers 404, and the phone says to use it once with the PC there.
- **Consequences:** about 8 MB on the phone for 20,000 files. A picture that only the phone has, or that the PC hasn't looked at, can't be compared.
- **Not seen** on a real phone.
