# Handoff: stories, links and accounts (Dec 24, 2026)

Branch `fix/tiktok-short-links`, one draft PR, from main at v1.2.22 (`afef8a2`). Everything below goes in this one PR.

## Rules from Kevin

- "Complete every task entirely: PC and phone, every look, edge cases, tests and documents. Don't ask for permission on the way: make ordinary choices yourself and list them in the report. If something is unclear, take the most sensible reading and say which one. Ask me only before something that can't be undone or publishes a release. Never leave a part out and only mention it at the end."
- Run tests and builds locally, not on GitHub. One coding job at a time, no parallel agents: usage is limited.
- No merge and no push to main without Kevin's new yes: every push to main publishes a release. The last pushed commit then must hold neither `[skip ci]` nor `[beta]`.
- Kevin wants the code-review channel to review before a merge. A cloud session can't message it, so tell Kevin when it is ready and Kevin asks for it.
- Commits follow docs/COMMITS.md, with no AI names or footers, in the PR either.
- Behaviour stays configurable. Every notice times out or has a close button (AGENTS.md).
- No ways around private accounts or bot checks. Never ask for Kevin's cookies.

## What Kevin asked for, in their words

| # | Request | State |
| --- | --- | --- |
| 1 | "It doesnt have vt link support" | done |
| 2 | "the pc cant read a single link post (mobile works), it would instead download all the account contents" | done |
| 3 | "it would only download the main gallery and profile picture, not the story or saved story" | stories done, saved stories left out (below) |
| 4 | "please also additionally add saved stories for tiktok like instagram", then "in the web version of tiktok, i cant view the saved story anywhere, only the temp story, would that pose a risk" | left out, Kevin was told why |
| 5 | "It is only successful when i download with the explicit vt story link, but it would create a new albums instead, not to the existing user albums" | done; how to merge the albums made so far is still to be written for Kevin |
| 6 | "this link doesnt auto redirect to the user and it is detected as other url, not Instagram https://www.instagram.com/share/Rt37JFpj-" | done, also Reddit, Pixiv and Facebook share links |
| 7 | "in the instagram stories download (either saved story or temp story) it would always show 1 failed despite all being safe" | done |
| 8 | "would be cumbersome init if i need to go to download page to ensure story or other preset ticked, make it configurable in the update with limits menu", "make the ui better for both pc and mobile" | written on both, typechecks, UNTESTED |
| 9 | "the late user album would naturally have the sns tag at the end of the username, like claude_instagram. And when i try to update that late user album, surprise, it shows the account doesnt exist" | done |
| 10 | "make it more safety proof by using other identifiers than just pure plain text username" | done in code, documents left |
| 11 | "add a tag about where the user is from (IG, X, Others, etc), keep it concise. The albums itself is safe since it already shows the sns" (users grid and list) | not started |
| 12 | "The thing i am most concerned about is the migration, i already have few folders using the old format of user_sns. How would you resolve it since it now uses tags, how about the existing profile with no explicit username identifier" | evidence logic done, "ask once" and the display name not started |
| 13 | "have a specific filter in the albums for the story (keep it merged with saved story and temp story) for both IG and Tiktok, by default it should be selected to post only, but user can toggle to all or story only" | not started |

## Done (tested when committed)

- `b07dc09`: an album such as `claude_instagram` asks for `claude`; the wrong pause it got is taken back. `lib/folder-source.ts`, `server/folder-site.ts`, `site-split.ts`.
- `18aba0f`: vt/vm and share links, one post only on the PC, TikTok stories asked for in more ways, no false "1 failed".
- `c9b1ad2`: the site's permanent number (`packages/shared/src/lib/account-id.ts`). X, Instagram and Bluesky find a renamed account by it. TikTok and Reddit can only be guarded: a reused username stops with `otherAccount`/`reused`. Pixiv's account already is the number. Other URLs have none. It fills in by itself at the next update.

## Update with limits (last commit, unfinished)

- `packages/shared/src/lib/update-take.ts` holds the rules. The choice is kept per account in `gallery.json` (`take`, with its time), and stands above the "Stories in updates" setting. A later download with other choices is the newer word. "Only this time" goes in the run as `ownContent`/`ownMedia`.
- Server `library-commands.ts` (`planFor`, `accountTakes`, `changeTakes`), PC `update-limit-dialog.tsx`, phone `update-limits.tsx` with `state/phone.ts` for away from the PC. Several accounts at once work through the selection bars.
- Left: unit tests (update-take, library-commands, folder-site, hooks, phone-downloads, state/phone), e2e that use the old dialog's labels ("Newest files" and so on), the Kotlin compile (`Sync.kt`, `NEWER`), pictures in every look.

## Not started, with the design

- **Ask once which account (12).** An album with no `source.account` that isn't own files or Singles gets a mark on `LibraryEntry` (`library-data.ts`, `account-page.ts`, `mobile/hooks.ts`). One dialog "Set account" on PC and phone (site plus username or link) saves `source` `{ site, account, at: Date.now() }` with `rememberSources`; `at` already counts as the user's word in `folder-source.ts`. Keep `id` for the same site, but drop it when the health is `reused` and the same username is saved again. The error text for `reused` already names "Set account", so it must exist before a release. The phone needs a new action beside `account.rename`. In the Updates menu it replaces "Download…" for `noSite`. A real username that ends in `_instagram` stays whole.
- **Site tag (11).** Short names (IG, X, TikTok, Other…) from the recorded site, never the folder's name: grid, list, search, selection, pickers, both apps, every look, light and dark. A `user_sns` folder shows the plain username plus the tag only when `baseOfDisambiguated(folder, site)` equals the known account; search finds both names. No folder is renamed, moved or merged. PC `library-covers.tsx`, `library-table.tsx`, `quick-jump.tsx`, `recent-accounts.tsx`; phone `album-card.tsx` (`CardLabel` has fixed heights), `account-list.tsx`.
- **Story filter (13).** Posts only (default), All, Stories only, for Instagram and TikTok albums; stories and highlights count as one. It replaces the Stories entry of `GALLERY_FILTERS`/`filtersWith` in `gallery.ts` and sits beside Photos/Videos/Favorites. The viewer's swipe order, Drive and offline follow it. An album with only stories must not look empty at first.
- **Documents.** ADR-47 (links, TikTok stories), ADR-48 (permanent number), update choices, DESIGN.md, INVARIANTS.md; postmortems for the suffixed album, the post link that took the whole account, and the false "1 failed".
- **Tell Kevin at the end.** How to move or merge albums that vt links made, each migration case, the identifier per site, and since when post links took the whole account (`7b4d5f2` Nov 11, `followLink` in `717cd06` Dec 8; the phone was fixed in `db7cc43` and `d5d9f79`).

## Dead ends

- TikTok saved stories: the website doesn't show them (gallery-dl discussion 9438, yt-dlp issue 16775). Only TikTok's private app interface or third-party viewers would, which could put an account at risk, so don't build on those without Kevin's yes. No option that does nothing.
- TikTok and Instagram were blocked where this was written, so nothing ran against the real sites: vt links, stories and numbers were tried on gallery-dl with stand-in answers only.
- The Kotlin since `afef8a2` hasn't been compiled. `npm run screens:github -w apps/mobile -- <words>` builds it on a side branch.

## Test state

- At `c9b1ad2` the tests passed except these, which fail on main too on Linux: singles ("is never updated, renamed or taken"), state.property ("an album holds each post once"), update-check.property ("the check's answer names only accounts"), hooks ("full desktop form"). drive.test can fail under load.
- The last commit only passed the typecheck: no tests, lint or build.
- Run: `npx vitest run -c apps/desktop/vitest.config.mts`, `npm test -w apps/mobile`, `npm run lint`, `npm run typecheck`, `npm run build`.
- `scripts/cloud-setup.sh` is untested apart from its syntax.
