import { describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import { findSharedLink } from "@grabberx/shared/lib/shared-link";
import { blockedReason, deriveForm, formOfAccount, hintLine, hintTarget, newForm, PC_TOO_OLD_FOR_STORIES, phoneHint, queuedMessage, specForOldPc, takeLink, typeAccount } from "./download-form";
import type { DownloadForm, RunDefaults } from "./download-form";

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
});

describe("a pasted link", () => {
  it("is one post on a named site's form until the name is edited, and on the Other URL form too", () => {
    const pasted = typeAccount(newForm(DEFAULTS), "https://www.instagram.com/p/abc/");
    expect(derive(pasted).spec).toMatchObject({ site: "url", folder: "instagram_posts" });

    expect(typeAccount(pasted, "x").link).toBeNull();

    const form = typeAccount(newForm(DEFAULTS, "url"), "https://www.instagram.com/p/abc/");

    expect(derive(form).spec).toMatchObject({ site: "url", account: "https://www.instagram.com/p/abc/", folder: "instagram_posts" });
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

describe("TikTok", () => {
  const plan = { site: "tiktok" as const, account: "olga", folder: "tiktok.com__olga", media: "all" as const, layout: { kind: "flat" as const }, advanced: { ...DEFAULT_ADVANCED }, simulate: false };
  const known = [{ folder: "tiktok.com__olga", spec: plan, paused: false, stamp: "1" }];

  it("takes a profile's link as the account, and one video beside its other files", () => {
    const profile = typeAccount(newForm(DEFAULTS), "https://www.tiktok.com/@olga?lang=en");
    expect(derive(profile)).toMatchObject({ folderName: "olga", spec: { site: "tiktok", account: "olga" } });
    const video = shared("https://www.tiktok.com/@olga/video/7300000000000000001");
    expect(derive(video)).toMatchObject({ singlePost: true, folderName: "olga", spec: { site: "url", folder: "olga" } });
    expect(derive({ ...video, onlyPost: false }).spec).toMatchObject({ site: "tiktok", account: "olga" });
  });

  it("goes on in the folder an account had as a pasted link, one video of it too", () => {
    for (const form of [typeAccount(newForm(DEFAULTS, "tiktok"), "olga"), shared("https://www.tiktok.com/@olga/video/7300000000000000001")]) {
      const hint = phoneHint(hintTarget(form), null, known, []);
      expect(hint).toMatchObject({ folder: "tiktok.com__olga", resolvedLayout: { kind: "flat" } });
    }
    const other = { ...known[0]!, folder: "m.tiktok.com__olga", spec: { ...plan, folder: "m.tiktok.com__olga" } };
    expect(phoneHint(hintTarget(typeAccount(newForm(DEFAULTS, "tiktok"), "olga")), null, [other], [])).toMatchObject({ folder: "m.tiktok.com__olga" });
    const fresh = phoneHint(hintTarget(typeAccount(newForm(DEFAULTS, "tiktok"), "pia")), null, known, []);
    expect(fresh).toMatchObject({ kind: "new", folder: "pia" });
  });

  it("is asked of an older PC the way that PC knows it, into the folder it has there", () => {
    const { spec } = derive(typeAccount(newForm(DEFAULTS, "tiktok"), "olga"));
    const asked = specForOldPc(spec);
    expect(asked).toMatchObject({ site: "url", account: "https://www.tiktok.com/@olga" });
    expect(asked.folder).toBeUndefined();
    expect(specForOldPc({ ...spec, folder: "mine" }).folder).toBe("mine");
    expect(specForOldPc(derive(shared("https://www.tiktok.com/@olga/video/7300000000000000001")).spec).folder).toBe("tiktok.com__olga");
    const x = derive(typeAccount(newForm(DEFAULTS), "alice")).spec;
    expect(specForOldPc(x)).toEqual(x);
  });

  it("opens the form for an account of the library, by its own name and in its own folder", () => {
    const shown = ({ spec, accountInput, folder }: DownloadForm) => [spec.site, accountInput, folder];
    expect(shown(formOfAccount(DEFAULTS, "tiktok.com__olga", "tiktok", [plan]))).toEqual(["tiktok", "olga", "tiktok.com__olga"]);
    expect(shown(formOfAccount(DEFAULTS, "tiktok.com__olga", "url", []))).toEqual(["tiktok", "olga", "tiktok.com__olga"]);
    expect(shown(formOfAccount(DEFAULTS, "alice", "x", []))).toEqual(["x", "alice", ""]);
    expect(shown(formOfAccount(DEFAULTS, "alice_x", "x", [{ ...plan, site: "x", account: "alice", folder: "alice_x" }]))).toEqual(["x", "alice", "alice_x"]);
  });
});

describe("stories", () => {
  it("are part of a download where the site has them, and of none that is one post", () => {
    const form = { ...typeAccount(newForm(DEFAULTS, "instagram"), "nora"), content: ["stories", "posts"] as DownloadForm["content"] };
    expect(derive(form).spec.content).toEqual(["stories", "posts"]);
    expect(derive({ ...form, spec: { ...form.spec, site: "x" } }).spec.content).toBeUndefined();
    expect(derive({ ...shared("https://www.instagram.com/nora/p/abc/"), content: form.content }).spec.content).toBeUndefined();
    expect(derive(typeAccount(newForm(DEFAULTS), "https://www.instagram.com/stories/nora/")).spec).toMatchObject({ site: "instagram", account: "nora", content: ["stories"] });
    expect(newForm({ ...DEFAULTS, storyUpdates: "always" }).content).toEqual(["stories", "posts"]);
  });

  it("wait for an update of a PC that doesn't know them, and posts don't", () => {
    const form = { ...typeAccount(newForm(DEFAULTS, "instagram"), "nora"), content: ["stories", "posts"] as DownloadForm["content"] };
    expect(blockedReason(form, derive(form), null, true, true)).toBe(PC_TOO_OLD_FOR_STORIES);
    expect(blockedReason(form, derive(form), null, true)).toBeNull();
    const posts = { ...form, content: ["posts"] as DownloadForm["content"] };
    expect(blockedReason(posts, derive(posts), null, true, true)).toBeNull();
  });
});
