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
| 5 | "It is only successful when i download with the explicit vt story link, but it would create a new albums instead, not to the existing user albums" | done; how to merge the albums made so far is at the end |
| 6 | "this link doesnt auto redirect to the user and it is detected as other url, not Instagram https://www.instagram.com/share/Rt37JFpj-" | done, also Reddit, Pixiv and Facebook share links |
| 7 | "in the instagram stories download (either saved story or temp story) it would always show 1 failed despite all being safe" | done |
| 8 | "would be cumbersome init if i need to go to download page to ensure story or other preset ticked, make it configurable in the update with limits menu", "make the ui better for both pc and mobile" | done, tested; the phone's Kotlin waits for a build (below) |
| 9 | "the late user album would naturally have the sns tag at the end of the username, like claude_instagram. And when i try to update that late user album, surprise, it shows the account doesnt exist" | done |
| 10 | "make it more safety proof by using other identifiers than just pure plain text username" | done |
| 11 | "add a tag about where the user is from (IG, X, Others, etc), keep it concise. The albums itself is safe since it already shows the sns" (users grid and list) | done |
| 12 | "The thing i am most concerned about is the migration, i already have few folders using the old format of user_sns. How would you resolve it since it now uses tags, how about the existing profile with no explicit username identifier" | done (ADR-49) |
| 13 | "have a specific filter in the albums for the story (keep it merged with saved story and temp story) for both IG and Tiktok, by default it should be selected to post only, but user can toggle to all or story only" | done |

## Done (tested when committed)

- `b07dc09`: an album such as `claude_instagram` asks for `claude`; the wrong pause it got is taken back. `lib/folder-source.ts`, `server/folder-site.ts`, `site-split.ts`.
- `18aba0f`: vt/vm and share links, one post only on the PC, TikTok stories asked for in more ways, no false "1 failed".
- `c9b1ad2`: the site's permanent number (`packages/shared/src/lib/account-id.ts`). X, Instagram and Bluesky find a renamed account by it. TikTok and Reddit can only be guarded: a reused username stops with `otherAccount`/`reused`. Pixiv's account already is the number. Other URLs have none. It fills in by itself at the next update.

## Done since

- Story view, Set account, the site's tag and the tests for Update with limits. Decisions are in ADR-46 to ADR-49, rules in `docs/INVARIANTS.md`, the three faults that were released in `docs/postmortems`.

## Left

- The Kotlin since `afef8a2` (`Downloads.kt`, `Engine.kt`, `GrabberxDownloadsModule.kt`, `Sync.kt`) hasn't been compiled: a pull request's build leaves the APK out, and an Android SDK needs a yes to Google's licences.
  `npm run screens:github -w apps/mobile -- <words>` builds it on a side branch and photographs the phone's screens in every look. Neither has been done, so look at them before a release.
- Nothing ran against the real TikTok or Instagram.

## Merging an album a vt link made

Nothing is moved by itself. While grabberX is closed, copy the files of the extra album into the same folders (`Image`, `Video`, `Stories`) of the account's own, and look before you delete the extra one. File names carry
the post's number, so a file with the same name is the same file. The next update of the account may download posts again that only the extra album's `archive.sqlite3` knew; they replace nothing.

## Dead ends

- TikTok saved stories: the website doesn't show them (gallery-dl discussion 9438, yt-dlp issue 16775). Only TikTok's private app interface or third-party viewers would, which could put an account at risk, so don't build on those without Kevin's yes. No option that does nothing.
- TikTok and Instagram were blocked where this was written, so nothing ran against the real sites: vt links, stories and numbers were tried on gallery-dl with stand-in answers only.
- The Kotlin since `afef8a2` hasn't been compiled. `npm run screens:github -w apps/mobile -- <words>` builds it on a side branch.

## Test state

- These four fail on main too on Linux: singles ("is never updated, renamed or taken"), state.property ("an album holds each post once"), update-check.property ("the check's answer names only accounts"), hooks ("full desktop form").
- Run: `npx vitest run -c apps/desktop/vitest.config.mts`, `npm test -w apps/mobile`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm run test:e2e`.
- `scripts/cloud-setup.sh` was run with `GX_ANDROID=0`: the packages installed, and the browser's download failed where `cdn.playwright.dev` is blocked.
