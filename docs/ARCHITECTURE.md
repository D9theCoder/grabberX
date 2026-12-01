# Architecture Handoff: grabberX

A local Next.js app that builds `gallery-dl` commands from a form, runs them as child processes on
this PC, and streams progress back to the browser.

Verified against the running system on 2026-11-11: gallery-dl **1.32.19** at
`C:\tools\gallery-dl.exe`, Node **22.17.0**, npm **11.6.4**, Next.js docs for **16.4**.

---

## 1. Requirements

### Functional

| # | Requirement |
|---|---|
| F1 | Pick a site (X first; Instagram, Bluesky, Pixiv, Reddit and "any URL" behind a beta flag) |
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
  No `web/` subfolder. (User requirement.)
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

A **pure function** in `src/lib/command.ts` with no Node imports. The client imports it for the live
preview, and the server imports it to actually spawn. Because both use the same code, the preview
can't drift from what runs. The server never trusts the client's argv: it rebuilds argv from the
validated `JobSpec`.

---

## 3. Data model

```ts
// src/lib/spec.ts: shared, validated with zod on the server
type SiteId = 'x' | 'instagram' | 'bluesky' | 'pixiv' | 'reddit' | 'url'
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
  errorKind?: 'auth' | 'notFound' | 'rateLimit' | 'diskFull' | 'binaryMissing' | 'unknown'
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
```

History reads `runs/*.json` (200 small files at most, pruned by the retention setting).
No SQLite of our own: gallery-dl's archives are the only databases, and **the app never opens
them for writing**.

---

## 4. Command builder: UI → gallery-dl flags

| UI | Flag(s) | Notes |
|---|---|---|
| Site X + account | URL `https://x.com/<acct>/media` | |
| Media: images | `-o twitter.videos=false -o twitter.gifs=false --filter "extension in ('jpg','jpeg','png','webp')"` | Same as the commands in AGENTS.md |
| Media: videos | `-o twitter.videos=true -o twitter.gifs=true --filter "extension in ('mp4','webm','mov','m4v')"` | |
| Media: all | Two steps: images, then videos, **sequential** in one run | Required: both steps share one archive (SQLite lock) |
| Date from / to | `--date-after`, `--date-before` | `--date-after` also ends extraction early on date-ordered feeds |
| Layout | `-o 'directory=[...]'` JSON | Built with `JSON.stringify`, so quoting is always valid (the single-quote bug in AGENTS.md can't happen) |
| Archive | `--download-archive <root>/<acct>/archive.sqlite3` | **Always** added; not a user option |
| Image size | `-o twitter.size=["orig"]` (only when not `orig`) | Default is already `orig` |
| Retweets / replies | `-o twitter.retweets=…`, `-o twitter.replies=…` | |
| Sleeps | `--sleep-request`, `--sleep`, `--sleep-429` | Omitted when 0 / default |
| Retries | `-R N` | |
| Bandwidth | `--limit-rate` | |
| File size | `--filesize-min`, `--filesize-max` | |
| Stop when caught up | `-A N` | Default on for accounts already on disk |
| Only newest N | `--range 1-N` | |
| Metadata | `--write-metadata` | |
| Overwrite | `--no-skip` | |
| Cookies | `--cookies-from-browser firefox[:profile]` | |
| Proxy | `--proxy` | |
| Preview files | `--simulate` | Prints the would-be files, writes nothing |
| (always) | `--no-colors` | Clean lines for the parser (see §5) |

Per-site differences (URL shape, which media flags exist, whether size options exist) live in one
**site registry**, `src/lib/sites.ts`: `{ id, label, urlFor(acct), handlePattern, mediaOptions(media),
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
| stderr | `[<category>][error] …` | `log/error`; classify into `errorKind` by keyword (`login`/`401` → auth, `not found`/`suspended` → notFound, …) |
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

```
D:\Photos\p\scrapper\
├─ AGENTS.md  skills-lock.json  .agents/  .claude/        (existing tooling, unchanged)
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

- **Media index** (`src/server/media-index.ts`). One JSON file per folder under `.gather/index/`, keyed by the
  folder path: each file's size, modified time, image width and height, and video length. An entry counts only
  while size and modified time match. The page reads it without opening any media file; `/api/media/dims` fills
  the gaps by reading the first 64 KB of each new image (`src/server/image-size.ts`, falling back to `sharp`).
- **Thumbnail gate** (`src/server/thumbs.ts`). At most three decodes at once, grid requests (`now`) ahead of the
  warmer (`idle`, one slot at most), and two callers asking for the same thumbnail share one decode. `sharp` runs
  two libvips threads per image. The Electron shell raises `UV_THREADPOOL_SIZE` to 16 for the server, because
  file reads and `sharp` share libuv's pool and the default four let a big folder starve page loads.
- **Warmer** (`src/server/thumb-warmer.ts`). After a real run (the queue's sweep emits `folderChanged`) and once
  15 s after start, it walks each account, completes the index and builds missing 480 px thumbnails newest first,
  pausing while the grid is asking. It stops after 768 MB per session; the cache cap is 1 GB.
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
| Leaking cookies | The app never reads or stores cookies; gallery-dl reads Firefox directly. Logs are written as-is, but the run-detail page masks values that look like `auth_token=` / `ct0=`. |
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
// src/server/run-queue.ts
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

- **Decision:** `next.config.ts` has no `cacheComponents` and no `partialPrefetching`, although the
  Next 16.4.6 `create-next-app` template enables both.
- **Why:** With Cache Components on, Next 16 removes the `dynamic` and `runtime` route segment
  exports, so the SSE handler in §6.3 (`dynamic = 'force-dynamic'`, `runtime = 'nodejs'`) would fail
  the build. Every page here reads live process and file system state, so there is nothing worth
  prerendering or caching across requests.
- **Revisit if:** the app ever serves slow-changing data worth caching. Then adopt `use cache` per
  function and drop the segment exports from the SSE route.

### ADR-9: Windows installer with Electron

- **Decision:** `electron-builder` (NSIS, per-user) wraps the Next `standalone` output. The Electron main
  process (`electron/main.cjs`) picks a free loopback port, starts `server.js` as a utility process and
  loads it in a window. `gallery-dl.exe` ships as a pinned, SHA-256-checked seed and is copied to
  `%APPDATA%\gatherin` on first run, where `gallery-dl --update` can replace it.
- **Why:** Users get a double-click install with no Node, no terminal and no `npm run`. The server code is
  unchanged; only paths, the port and the first-run flow became configurable (`src/server/env.ts`).
- **Consequences:** App files (`resources/`) are replaced on update and never hold data. State lives in
  `GATHER_HOME` (`%APPDATA%\gather`), the library in a user-chosen folder; the uninstaller keeps both.
  Quitting sends the server a `shutdown` message (`src/server/shutdown-hook.ts`) because Windows has no
  SIGTERM. Packaged mode (`GATHER_PACKAGED=1`) refuses to fall back to `process.cwd()`.
- **Revisit if:** the size (~150 MB installer) matters; the alternative is a Node-less shell such as Tauri
  with a smaller sidecar, at the cost of Rust glue.

### ADR-10: Parallel downloads as several gallery-dl processes on one profile

- **Decision:** A step can run as 2 to 4 gallery-dl processes ("workers") on the same profile. Worker *i* of
  *N* gets `--range i::N` (every Nth file, counted after the extension filter) and its own
  `downloader.part-directory` (`<acct>/.gather-parts/w<i>`). All workers share the step's folder and the
  account's `archive.sqlite3`. They start 1 s apart (`src/server/workers.ts`); Stop stops every worker and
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
- **Consequences:** Each worker lists the whole profile, so N workers make N times the listing requests;
  `SiteDef.parallel` keeps it off for X, Instagram, Pixiv and Reddit, also when one of their pages is pasted
  as an "Other URL" (`siteForUrl`). A blocked count stays in the form but never reaches the run spec. A preview
  creates no folder; if creating the folder fails, the step runs as one process and logs why. "Stop when
  caught up" counts per worker.
- **Revisit if:** gallery-dl gains in-process parallel downloads, or a site proves to rate-limit the listing.

### ADR-11: Read-only mobile gateway on private networks

- **Decision:** An opt-in gateway (`src/server/mobile/`) can listen on `0.0.0.0:3211` (`GATHER_MOBILE_PORT`) and forward a strict
  allowlist to the app on `127.0.0.1:3210`. The desktop app, its Server Actions and every write route are never reachable through
  it: only `GET`/`HEAD` for the `/m` pages, `/api/media`, `/api/media/poster` and static assets, `POST /api/media/zip` (a read-only
  zip download, same-origin only), plus two `POST` routes the gateway answers itself (pair, logout) and the opt-in routes of ADR-12 and ADR-15. Anything else is a 404. Phones pair with a one-time QR token and then hold a per-device,
  hashed, revocable session cookie.
- **Why:** The owner wants to browse the PC's library from Android. Opening port 3210 would expose Run, Stop, Settings and
  open-folder to the network. A gateway makes the exposed surface one small, testable file, and Next stays as it is.
- **Supersedes in part:** ADR-7's "local only" still holds for the desktop UI and for `src/proxy.ts`. It no longer holds for the
  gateway, which is off by default.
- **Rules:** Only loopback, RFC1918, tailnet (`100.64.0.0/10`) and IPv6 link-local/ULA peers are served; others are closed at connect.
  The `Host` header is never an authorization check. The gateway is not a firewall: the token and cookie decide access.
- **Revisit if:** the library becomes more sensitive (per-device account lists), or a native app is needed (offline, bulk save).

### ADR-12: Opt-in remote downloads from paired phones

- **Decision:** A paired phone can be granted a per-device `canDownload` flag (off by default, stored in `.gather/devices.json`,
  toggled per phone in desktop Settings → Mobile gallery). When enabled for that phone's session cookie, the gateway allows
  `POST /m/api/downloads` and `POST /m/api/downloads/stop` (for phone-started runs only,
  reusing `RunQueue.stop` with `taskkill /T /F` and `.part` cleanup), alongside session-only `GET /m/api/downloads`, `/m/download`,
  `/m/share`, and the PWA `share_target` in `src/app/manifest.ts`.
- **Scope (parity with the desktop):** `/m/download` renders the desktop `RunForm`, so a phone can start anything the
  desktop Run screen can: every site, **Other URL**, dates, layouts, folder names, and Advanced options. The request body is
  one of `{ mode: "run", spec }` (the form's `JobSpec`), `{ mode: "account", site?, account, kind }` and
  `{ mode: "link", url, kind }` (share sheet shortcuts filled from the PC's default settings), or `{ mode: "post", url }`
  (single X post). All four end in `prepareRunSpec` (`src/server/run-request.ts`): `parseJobSpec`, `validateAccount`,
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

- **Decision:** Paired phones can opt into caching a browsable offline copy of the PC library when enabled in PC Settings
  → **Offline on phone** (`.gather/offline.json`, `enabled: false` by default, with `accounts: "all" | string[]`,
  `includeImages`, `includeVideos`). Three layers build on one another:
  1. **Library index** (`GET /m/api/offline/index`, session-protected, allowlisted in `classifyRoute`): returns included
     accounts and per-file metadata (reusing `listAccounts` and `.gather/index/` dimensions/durations, cached by directory
     mtime signature and invalidated on `folderChanges` or settings changes) with a strong `ETag` (`If-None-Match` → `304`)
     and `?since=<version>` incremental deltas. The phone stores the index in IndexedDB (`gather-m-offline`, native API).
  2. **Thumbnails** (`GET /m/api/offline/thumb`, session-protected, allowlisted in `classifyRoute`): PC-side 320 px WebP
     thumbnails for images and video posters, cached once per file under `.gather/offline-thumbs/` (512 MB cap). Generation
     is throttled to 1 job at a time (`OfflineThumbScheduler` on `globalThis`), pauses while any `gallery-dl` run is active
     in `RunQueue` (HTTP returns `503` + `Retry-After: 5` on uncached requests during a run), and runs `ffmpeg` (optional:
     PATH from source, `GATHER_FFMPEG` only when packaged) with `-threads 1` and `os.setPriority(..., PRIORITY_BELOW_NORMAL)`.
     When `ffmpeg` is unavailable (and no desktop poster exists), video thumb requests answer `404` and the phone renders a
     monochrome placeholder; when neither `sharp` nor `ffmpeg` can encode an image, the route answers `501` and the phone
     falls back to a browser `<canvas>` 320 px resize of `/api/media`. The phone caches thumbnails in Cache Storage
     (`gather-m-offline-thumbs-v1`) keyed by `/m/api/offline/thumb?account=...&path=...&v=...`.
  3. **Offline app shell** (`/m/offline`): pure client-rendered gallery reading only IndexedDB + Cache Storage. Its lightbox
     (the same screens as the live phone gallery, fed from storage) checks `gather-m-offline-files-v1` (keyed by
     `/m/api/offline/file?account=...&path=...&v=...`) for a Layer 3 copy
     before falling back to `gather-m-offline-thumbs-v1`, playing cached MP4s via Blob URLs. `public/m/sw.js`
     (`gather-m-shell-v2`) precaches `/m/offline` and its `/_next/static/*` chunks and redirects failed `/m` navigations to
     `/m/offline?from=...` (falling back to the static `OFFLINE_HTML` only when no shell is cached). API routes are never
     auto-cached by the service worker.
  4. **Layer 3 reduced-quality offline copies** (`GET`/`HEAD /m/api/offline/file`, session-protected, allowlisted in
     `classifyRoute`): PC-prepared, phone-sized copies configured in `.gather/offline.json` (`selection: "all" | "newest"`,
     `newestCount`, `image: { enabled, maxEdge, maxKB, format, quality }`, `video: { enabled, maxHeight, bitrateKbps, audio,
     audioKbps, encoder, cpuThreads }`, `phoneBudgetMB`, `pcCacheMB`, `onlyWhenPluggedIn`, `prepareInBackground`).
     - **PC derivative cache** (`.gather/offline-files/`, `src/server/offline/derivatives.ts`): keyed by
       `sha1(account/path | v | presetId)` with `pcCacheMB` LRU eviction, atomic temp-file writes, and clean `taskkill /T /F`
       cleanup on shutdown or settings changes. Images already within `maxEdge` and `maxKB` in JPEG/WebP/PNG (non-animated,
       normal orientation) are served as-is; larger images resize via `sharp` (never upscaled), step quality down by 5 to a
       floor of 40, then reduce dimensions in 15% steps until within `maxKB`. Videos transcode via `ffmpeg` (PATH from source,
       `GATHER_FFMPEG` only when packaged) to H.264 + optional AAC MP4 with `-movflags +faststart` and even non-upscaled
       dimensions (`scale=-2:'trunc(min(maxHeight,ih)/2)*2'`). Encoder detection (`src/server/offline/encoder.ts`) runs
       `ffmpeg -hide_banner -encoders` once per process (cached on `globalThis`) and verifies hardware encoders in order
       `h264_nvenc` → `h264_qsv` → `h264_amf` via a tiny test encode, falling back to `libx264 -preset veryfast`.
     - **Throttling & scheduling**: `OfflineDerivativeScheduler` (on `globalThis`) runs strictly 1 job at a time at
       `PRIORITY_BELOW_NORMAL`, prioritizes on-demand phone requests ahead of optional background pre-generation
       (`src/server/offline/preloader.ts`, newest-first), and pauses while any `gallery-dl` run is active or while on battery
       when `onlyWhenPluggedIn` is enabled (`Win32_Battery.BatteryStatus`, cached 60 s; desktops without a battery count as
       plugged in). Uncached requests enqueue with priority and return `202` + `Retry-After` (or `503` + `Retry-After` when
       paused); cached responses return `200`/`206` with `Accept-Ranges: bytes`, `ETag`, and `immutable` caching.
     - **Phone sync & budget**: `GET /m/api/offline/index` includes `phoneBudgetBytes`, active preset IDs, per-file
       `offline: { bytes, ready, preset }` (or `noCopy: true`), and each account's site and favorite keys.
       `src/lib/offline-sync.ts` downloads, newest first and up to `phoneBudgetBytes`, only the copies that are
       already `ready`; it never polls or waits for one. It prunes files removed from the index, invalidated by a
       preset change, or over budget.
     - **Asking for copies**: the phone requests the index with `?prepare=1`, which runs one preparation pass even
       when `prepareInBackground` is off, bounded by the smaller of `pcCacheMB` and `phoneBudgetMB`. A second request
       during a pass makes it go round once more instead of restarting it. The response header
       `x-offline-paused: download|battery` says why nothing is being made.
     - **Files that cannot be converted**: a conversion that fails on an unchanged source (ffmpeg ran and failed, or
       an image decode error that is not a file system error) is recorded for 7 days in
       `.gather/offline-failed.json` (`src/server/offline/failures.ts`). The index marks the file `noCopy`, the file
       route answers `422`, and no scheduler tries it again until the file or the quality settings change.
     - **Background download**: where the browser has Background Fetch, 25 or more ready copies are handed to it as one
       registration (`gather-offline`, at most 1,000 URLs, within the remaining budget).
       `public/m/sw.js` stores the successful responses on `backgroundfetchsuccess` and `backgroundfetchfail`.
       Clearing, forgetting, revoking or stopping a sync aborts it.
- **Why:** Lets the user browse their library on Android when the PC is off or away from LAN/Tailscale without hosting the
  app or media on any external server.
- **Supersedes in part:** Reverses the earlier `public/m/sw.js` rule that account listings and media are never stored on the
  phone.
- **Privacy & revocation:** Anything synced to the phone (account names, filenames, thumbnails, and Layer 3 offline copies)
  is stored unencrypted in the browser profile and is visible to whoever can unlock the phone; the PWA relies on the
  phone's OS lock screen rather than adding a separate PIN. If the phone is revoked on the PC (`401` on index, thumb, or file
  sync), the sync client wipes IndexedDB, `gather-m-offline-thumbs-v1`, `gather-m-offline-files-v1`, and posts `CLEAR_CACHE`
  to the service worker. **Forget this phone** and **Clear offline data** also wipe local offline storage immediately.
- **One origin:** Browser storage (IndexedDB, Cache Storage, Service Worker) is partitioned per origin, so a LAN IP and a
  Tailscale IP act as separate apps. Pairing in PC Settings therefore defaults to and recommends the Tailscale address
  (`kind: "tailnet"`) whenever one is present, while letting the user pick another address.
- **Revisit if:** per-device offline account or quality policies are needed.

### ADR-14: The library is a gallery; folder layout is automatic

- **Decision:** The Run form, the phone's download form and Settings no longer offer a folder layout. A new run takes
  the layout of the account's latest real run, else what is on disk, else by type, resolved on the server. `Run again`
  and `Update` repeat the recorded layout. Files are never moved. Browsing ignores the layout: the desktop account page
  lists every media file of the account as one stream and sorts, filters and groups it there.
- **Gallery state:** favorites, "seen" marks and video resume points are plain JSON in `gallery.json` in the state
  folder (ADR-3), written only through desktop Server Actions. The desktop library pages also record each account's
  site there, because history is pruned and the site decides how a post is read from a file name. Nothing is written
  into media folders or `archive.sqlite3`. Phones read it, and change favorites only as ADR-15 allows.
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
  only an existing library account, and writes through `src/server/gallery-state.ts`. Phone pages only read
  `gallery.json` (`peekAccountMarks`, `readOnly` cards and favorites), so browsing from a phone changes nothing.
- **Why:** The phone is where the owner browses, and one list shared with the PC is the point of a favorite.
- **Supersedes in part:** ADR-11's read-only rule for this one route, and ADR-14's statement that the gateway exposes
  no gallery state.
- **Revisit if:** phones should keep favorites made while offline, or each phone needs its own list.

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

| Layer | What | How |
|---|---|---|
| `command.ts`, `parse-line.ts`, `spec.ts` | Pure functions, which hold most of the logic | Vitest unit tests with fixtures from real gallery-dl output |
| Runner | Spawn, stream, stop, `.part` cleanup | Integration test with a fake exe (a small Node script that prints fixture lines and sleeps) |
| UI | Form → preview → run panel states | Manual check against the DESIGN.md state tables. One Playwright happy path later if wanted. |

## 11. What to revisit as it grows

- **Scheduled updates** ("update all accounts nightly"): add a Windows Task Scheduler entry that
  calls a small endpoint or CLI script. Don't add a cron library to the app.
- **Thumbnails in Library:** needs a resize step (sharp) and a cache folder. Left out of v1 to
  keep it lean.
- **Post-processing** (zip, exec hooks): gallery-dl supports it. Expose it only if a real use comes up.
- **Concurrency > 1** works only if 429 rates stay low. Measure before raising the default.
