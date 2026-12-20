import { describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import { findSharedLink } from "@grabberx/shared/lib/shared-link";
import { blockedReason, deriveForm, hintLine, hintTarget, newForm, phoneHint, queuedMessage, takeLink, typeAccount } from "./download-form";
import type { RunDefaults } from "./download-form";

const DEFAULTS: RunDefaults = { defaultMedia: "all", cookies: { browser: "firefox" } };

const shared = (text: string) => takeLink(newForm(DEFAULTS), findSharedLink(text)!);
const derive = (form: ReturnType<typeof newForm>) => deriveForm(form, null, DEFAULTS);

describe("a shared link", () => {
  it("asks for one X post by its id, and for the account when the switch is off", () => {
    const form = shared("Look https://x.com/someone/status/1800000000000000001?s=20");

    expect(derive(form).spec).toMatchObject({ site: "x", account: "someone", postId: "1800000000000000001" });
    const account = derive({ ...form, onlyPost: false });
    expect(account.singlePost).toBe(false);
    expect(account.spec).toMatchObject({ site: "x", account: "someone" });
    expect(account.spec.postId).toBeUndefined();
  });

  it("asks for another site's post by its address, into the account's folder", () => {
    const form = shared("https://www.instagram.com/some.one/reel/AbC123/?igsh=x");
    const derived = derive(form);

    expect(derived.spec).toMatchObject({
      site: "url",
      account: "https://www.instagram.com/some.one/reel/AbC123/",
      folder: "some.one",
    });
    expect(hintTarget(form)).toEqual({ site: "url", account: derived.spec.account, folder: "some.one" });
    expect(queuedMessage(derived, false)).toBe("Queued one post into some.one/.");
    expect(derive({ ...form, onlyPost: false }).spec).toMatchObject({ site: "instagram", account: "some.one" });
  });

  it("keeps a post without an account a post, in the site's folder for posts", () => {
    const form = shared("https://vm.tiktok.com/ZMabc/");

    expect(derive({ ...form, onlyPost: false }).spec).toMatchObject({ site: "url", folder: "tiktok_posts" });
  });

  it("fills in a profile", () => {
    const form = shared("https://www.instagram.com/some.one/");

    expect(form.link).toBeNull();
    expect(derive(form).spec).toMatchObject({ site: "instagram", account: "some.one" });
  });
});

describe("a pasted link", () => {
  it("is one post on a named site's form, until the name is edited", () => {
    const pasted = typeAccount(newForm(DEFAULTS), "https://www.instagram.com/p/abc/");
    expect(derive(pasted).spec).toMatchObject({ site: "url", folder: "instagram_posts" });

    expect(typeAccount(pasted, "x").link).toBeNull();
  });

  it("is left as it is on the Other URL form", () => {
    const form = typeAccount(newForm(DEFAULTS, "url"), "https://www.instagram.com/p/abc/");

    expect(form.link).toBeNull();
    expect(derive(form).spec.folder).toBeUndefined();
  });
});

describe("multi-site folder collision hints", () => {
  it("auto-disambiguates a second site and blocks an explicit folder collision", () => {
    const known = [
      {
        folder: "alice",
        spec: {
          site: "x" as const,
          account: "alice",
          media: "all" as const,
          layout: { kind: "byType" as const },
          advanced: { ...DEFAULT_ADVANCED },
          simulate: false,
        },
        paused: false,
        stamp: "1",
        lastRunAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const autoForm = typeAccount(newForm(DEFAULTS, "instagram"), "alice");
    const autoHint = phoneHint(hintTarget(autoForm), null, known, []);
    expect(autoHint).toMatchObject({ kind: "new", folder: "alice_instagram", collidedWith: { folder: "alice", site: "x" } });
    const line = hintLine(autoHint, undefined, new Date());
    expect(line?.text).toContain("alice/ is X");
    expect(line?.text).toContain("alice_instagram/");
    expect(deriveForm(autoForm, autoHint, DEFAULTS).spec.folder).toBe("alice_instagram");

    const forcedForm = { ...autoForm, folder: "alice" };
    const forcedHint = phoneHint(hintTarget(forcedForm), null, known, []);
    expect(forcedHint?.kind).toBe("invalid");
    const derived = deriveForm(forcedForm, forcedHint, DEFAULTS);
    expect(blockedReason(forcedForm, derived, forcedHint, true)).toMatch(/already holds X/);
  });
});
