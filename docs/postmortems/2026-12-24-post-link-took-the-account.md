# A link to one post downloaded the whole account

- **Releases:** 0.1.0 to 1.2.22 on the PC. The phone had been fixed before that.
- **Effect:** a post's link typed or pasted into the Download page's account field became its account, and everything the account has was downloaded.

## Cause

The field takes what a link says about the account (since `7b4d5f2`, and `followLink` since `717cd06`). That the link was of one post was thrown away on the way.

## Why nothing caught it

The rule for the field was "a link gives its account", and it held. The phone's fix (`db7cc43`, `d5d9f79`) was made in the phone's own form, and nobody asked whether the PC had the same fault.

## Fix

`typed-link.ts` reads a typed link for both apps. A post's link turns **Only this post** on.

## Prevention

- `typed-link.test` and `account-input.property`: a post's link stays one post.
- `shortcuts.spec`: the same through the real page.
- A fault found in one app is looked for in the other, and fixed in `packages/shared`.
