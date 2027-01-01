"use client";

import { useEffect, useState, useTransition } from "react";
import { MEDIA_OPTIONS } from "@grabberx/shared/lib/update-take";
import type { KeyboardEvent, ReactNode } from "react";
import {
  checkCookies,
  checkGalleryDl,
  checkGalleryDlUpdate,
  saveSettingsAction,
  updateGalleryDl,
} from "@/app/actions";
import { AppName, AppUpdate } from "@/components/app-update";
import { AutomaticUpdatesForm } from "@/components/automatic-updates-form";
import { BackupSettings } from "@/components/backup-settings";
import { SettingsTabContext } from "@/components/settings-tab-link";
import { GlassSettingsGroup } from "@/components/glass-settings-group";
import { CloudIcon, DiskIcon, DownloadCircleIcon, PhoneIcon, SlidersIcon, SmoothIcon } from "@/components/icons";
import { GlassLens } from "@/components/liquid-glass/glass-lens";
import { BAR_GROUND, BarGlass, LIQUID_CHOSEN } from "@/components/ui/glass";
import { useClearTint, useGlass, useShadcn } from "@/components/look-provider";
import { Tabs, TabsList, TabsTrigger } from "@/components/shadcn/tabs";
import { DraftRow, SwitchRow, useSavedFlash } from "@/components/setting-fields";
import { Button } from "@/components/ui/button";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { StackedText } from "@/components/ui/stacked-text";
import { cn } from "@/lib/cn";
import type { SettingsTab } from "@/lib/settings-tabs";
import { browserLabel, cookieNotice, cookieSiteLabel } from "@/lib/cookie-check";
import type { CookieCheckKind } from "@/lib/cookie-check";
import { LOOKS, setLook, useLook, useTheme } from "@/lib/appearance";
import type { Look, ThemePreference } from "@/lib/appearance";
import { CaptionFillRow } from "@/components/caption-fill-row";
import { StartWithWindows } from "@/components/start-with-windows";
import { useShell } from "@/lib/shell";
import { STORY_UPDATES } from "@grabberx/shared/lib/spec";
import type { CookieBrowser, Media, Settings } from "@grabberx/shared/lib/spec";
import { STORY_UPDATE_HINTS, STORY_UPDATE_INFO, STORY_UPDATE_LABELS } from "@grabberx/shared/lib/stories";

type FieldKey =
  | "galleryDlPath"
  | "mediaRoot"
  | "cookies"
  | "profile"
  | "defaultMedia"
  | "historyRetention"
  | "concurrency"
  | "closeToTray"
  | "groupPosts"
  | "minFreeGB"
  | "saveCaptions"
  | "skipQuietAccounts"
  | "storyUpdates"
  | "removeEmptyAccounts"
  | "xList";

type Verdict = { tone: "info" | "danger"; text: string; canUpdate?: boolean };

/** The verdict beside Check cookies. A pressed button always answers, a pass included. */
const COOKIE_STATUS = [
  { value: "idle", text: "Not checked yet.", tone: "text-ink-2" },
  { value: "checking", text: "Asking x.com…", tone: "text-ink-2" },
  { value: "ok", text: "Signed in. x.com accepts these cookies.", tone: "text-ink" },
  { value: "signedOut", text: "Signed out of x.com.", tone: "text-danger" },
  { value: "unreadable", text: "The cookies can't be read.", tone: "text-danger" },
  { value: "unknown", text: "Couldn't tell. Check that you're online and gallery-dl is found, then try again.", tone: "text-warn" },
] as const;

const TABS = [
  { id: "general", label: "General", Icon: SlidersIcon },
  { id: "downloads", label: "Downloads", Icon: DownloadCircleIcon },
  { id: "motion", label: "Motion", Icon: SmoothIcon },
  { id: "phones", label: "Phones", Icon: PhoneIcon },
  { id: "storage", label: "Storage", Icon: DiskIcon },
  { id: "drive", label: "Drive", Icon: CloudIcon },
] as const satisfies ReadonlyArray<{ id: SettingsTab; label: string; Icon: unknown }>;

function Panel({ id, current, children }: { id: SettingsTab; current: SettingsTab; children: ReactNode }) {
  // Kept mounted: each form holds its own saved state, and switching tabs must not throw it away.
  return (
    <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} hidden={id !== current} className="flex flex-col gap-5">
      {children}
    </div>
  );
}

export function SettingsForm({
  desktop = false,
  initial,
  appVersion,
  versionPromise,
  initialTab = "general",
  motionSlot,
  mobileSlot,
  storageSlot,
  driveSlot,
}: {
  /** The desktop app is asking, so its rows are there from the first paint. */
  desktop?: boolean;
  initial: Settings;
  appVersion: string;
  /** The installed gallery-dl version, shown once the page's server render has found it. */
  versionPromise?: Promise<string | null>;
  initialTab?: SettingsTab;
  motionSlot?: ReactNode;
  mobileSlot?: ReactNode;
  storageSlot?: ReactNode;
  driveSlot?: ReactNode;
}) {
  const shell = useShell();
  const inShell = desktop || shell !== undefined;
  const { preference, choose } = useTheme();
  const look = useLook();
  const glass = useGlass();
  const faced = useClearTint() === undefined;
  const shadcn = useShadcn();
  const [update, setUpdate] = useState<Verdict | null>(null);
  const [checkingUpdate, startCheckUpdate] = useTransition();
  const [updating, startUpdate] = useTransition();
  const [settings, setSettings] = useState(initial);
  const [pathDraft, setPathDraft] = useState(initial.galleryDlPath);
  const [saved, setSaved] = useSavedFlash<FieldKey>();
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [check, setCheck] = useState<Verdict | null>(null);
  const [checking, startCheck] = useTransition();
  const [installed, setInstalled] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [cookieCheck, setCookieCheck] = useState<CookieCheckKind | null>(null);
  const [checkingCookies, startCookieCheck] = useTransition();

  // The installed version sits beside the update button, so show it without asking for a click.
  // A missing or broken path stays quiet here; pressing Check is what reports it.
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(versionPromise).then((version) => {
      if (cancelled) return;
      if (version) setInstalled(version);
      else if (version === null) setMissing(true);
    });
    return () => {
      cancelled = true;
    };
  }, [versionPromise]);

  async function save(key: FieldKey, patch: Partial<Settings>) {
    // Shown at once: a second press before the answer must turn a switch back, not repeat the first.
    const before = settings;
    setSettings((current) => ({ ...current, ...patch }));
    const result = await saveSettingsAction(patch);
    const kept = result.ok ? result.data : before;
    setSettings((current) => {
      const still = (Object.keys(patch) as (keyof Settings)[]).filter((name) => current[name] === patch[name]);
      return { ...current, ...Object.fromEntries(still.map((name) => [name, kept[name]])) };
    });
    if (result.ok) setSaved(key);
    setErrors((current) => ({ ...current, [key]: result.ok ? undefined : result.error }));
  }

  /** A number row: saves what changed, and clears an old error when the saved value is typed back. */
  const numberField = (key: "historyRetention" | "minFreeGB") => ({
    type: "number",
    value: String(settings[key]),
    error: errors[key],
    saved: saved === key,
    onCommit: (text: string) => {
      if (text.trim() !== "" && Number(text) !== settings[key]) void save(key, { [key]: Number(text) });
      else setErrors((current) => ({ ...current, [key]: undefined }));
      return text.trim() === "" ? (false as const) : undefined;
    },
  });

  /** A row whose save failed says why where its hint was. */
  const failure = (key: FieldKey, hint?: string) => ({
    hint: errors[key] ?? hint,
    hintTone: errors[key] ? ("danger" as const) : undefined,
  });

  function onCheck() {
    setCheck(null);
    startCheck(async () => {
      // Only the saved path is ever run, so a path typed and not yet saved is saved first.
      const typed = pathDraft.trim();
      if (typed !== "" && typed !== settings.galleryDlPath) {
        const saved = await saveSettingsAction({ galleryDlPath: typed });
        if (!saved.ok) {
          setCheck({ tone: "danger", text: saved.error });
          return;
        }
        setSettings(saved.data);
        setSaved("galleryDlPath");
      }
      const result = await checkGalleryDl();
      if (!result.ok) {
        setCheck({ tone: "danger", text: result.error });
        return;
      }
      setInstalled(result.data.version);
      setMissing(false);
      setCheck({ tone: "info", text: `Found gallery-dl ${result.data.version}.` });
    });
  }

  async function browseMediaRoot() {
    const picked = await shell?.pickFolder(settings.mediaRoot);
    if (picked && picked !== settings.mediaRoot) await save("mediaRoot", { mediaRoot: picked });
  }

  function onCheckUpdate() {
    setUpdate(null);
    startCheckUpdate(async () => {
      const result = await checkGalleryDlUpdate();
      setUpdate(
        result.ok
          ? { tone: "info", text: result.data.message, canUpdate: !result.data.upToDate }
          : { tone: "danger", text: result.error },
      );
    });
  }

  function onUpdate() {
    startUpdate(async () => {
      const result = await updateGalleryDl();
      setUpdate(
        result.ok
          ? { tone: "info", text: `Updated. Now running gallery-dl ${result.data.version}.` }
          : { tone: "danger", text: result.error },
      );
      if (result.ok) setInstalled(result.data.version);
    });
  }

  function onCheckCookies() {
    setCookieCheck(null);
    startCookieCheck(async () => {
      const result = await checkCookies();
      setCookieCheck(result.ok ? result.data.kind : "unknown");
    });
  }

  // Settings has no account to check, so the probe uses X, the primary site.
  const cookieLabels = { browser: browserLabel(settings.cookies.browser), site: cookieSiteLabel("x") };
  const cookieMessage = cookieCheck ? cookieNotice(cookieCheck, cookieLabels) : null;

  const cookieStatus = checkingCookies ? "checking" : cookieCheck === null || cookieCheck === "skipped" ? "idle" : cookieCheck;

  const attention: Partial<Record<SettingsTab, boolean>> = { general: cookieMessage !== null, downloads: missing };

  function showTab(next: SettingsTab) {
    setTab(next);
    window.history.replaceState(null, "", next === "general" ? "/settings" : `/settings?tab=${next}`);
  }

  function onTabKey(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.findIndex((entry) => entry.id === tab) + step + TABS.length) % TABS.length]!;
    showTab(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }

  return (
    <SettingsTabContext value={showTab}>
      {/* The tabs say where this is. The title is for who can't see them. */}
      <h1 className="sr-only">Settings</h1>
      {shadcn ? (
        <Tabs value={tab} onValueChange={(next) => showTab(next as SettingsTab)} className="sticky top-0 z-10 border-b bg-background px-3 py-3">
          <TabsList aria-label="Settings" className="mx-auto max-w-full">
            {TABS.map(({ id, label, Icon }) => (
              <TabsTrigger key={id} id={`tab-${id}`} value={id} aria-controls={`panel-${id}`} className="px-3">
                <Icon />
                {label}
                {attention[id] ? <span role="img" aria-label="needs attention" className="size-1.5 rounded-full bg-destructive" /> : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : (
        // In glass it lies in a toolbar, for the fade that a page passes into under one.
        <div data-toolbar={glass ? "" : undefined} className={glass ? "flex justify-center pt-2.5" : "contents"}>
          <div
            role="tablist"
            aria-label="Settings"
            onKeyDown={onTabKey}
            data-glass-host={glass ? "" : undefined}
            className={cn(
              "flex justify-center",
              glass && BAR_GROUND,
              glass
                ? "isolate w-fit gap-1 rounded-full p-1"
                : "sticky top-0 z-10 gap-1 border-b border-line bg-paper px-3 py-2.5 max-sm:gap-0 max-sm:px-1",
            )}
          >
            {/* The kit's GlassTabs, on the app's own tabs: they stay tabs, with their panels and keys. Its glass has to come first. */}
            {glass ? <BarGlass /> : null}
            {glass ? <GlassLens value={tab} /> : null}
            {TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                id={`tab-${id}`}
                type="button"
                role="tab"
                aria-selected={tab === id}
                aria-controls={`panel-${id}`}
                tabIndex={tab === id ? 0 : -1}
                onClick={() => showTab(id)}
                className={cn(
                  "relative flex h-8 items-center px-3 text-label max-sm:px-1.5",
                  glass ? "rounded-full" : "rounded-md",
                  glass ? "text-ink" : tab === id ? "text-link" : "text-ink-2",
                  !glass && (tab === id ? "bg-fill" : "hover:bg-fill"),
                )}
              >
                {glass && tab === id ? (
                  <span aria-hidden="true" data-glass-highlight="" className={cn("absolute inset-0 rounded-full [[data-glass-moving]_&]:opacity-0", faced ? "bg-black/[0.075] dark:bg-black/[0.34]" : LIQUID_CHOSEN)} />
                ) : null}
                <span className="relative z-20 flex items-center gap-1.5">
                  <Icon className="size-4 max-sm:hidden" />
                  {label}
                </span>
                {/* A label rather than hidden text: the glass lens would paint hidden text as it passes over. */}
                {attention[id] ? <span role="img" aria-label="needs attention" className="absolute top-1 right-1 z-20 size-2 rounded-full bg-danger" /> : null}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mx-auto w-full max-w-150 px-5 py-6 sm:px-6">
        <Panel id="general" current={tab}>
          <Group>
            <Row label="Appearance" hint="System follows Windows.">
              <Segmented
                label="Theme"
                size="sm"
                value={preference}
                onChange={(value) => choose(value as ThemePreference)}
                options={[
                  { value: "system", label: "System" },
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                ]}
              />
            </Row>
            <Row label="Look">
              {/* Remounted once the saved choice is read, so the thumb is placed there instead of sliding to it. */}
              <Segmented
                key={look ?? "unread"}
                label="Look"
                size="sm"
                value={look ?? ""}
                onChange={(value) => setLook(value as Look)}
                options={[...LOOKS]}
              />
            </Row>
            <DraftRow
              wide
              label="Library folder"
              value={settings.mediaRoot}
              error={errors.mediaRoot}
              hint="Account folders live here."
              saved={saved === "mediaRoot"}
              onCommit={(mediaRoot) => {
                // Left empty: put the saved folder back (returning false resets the draft).
                if (mediaRoot.trim() === "") {
                  setErrors((current) => ({ ...current, mediaRoot: undefined }));
                  return false;
                }
                if (mediaRoot !== settings.mediaRoot) void save("mediaRoot", { mediaRoot });
                // Back to the saved folder after a failed save: nothing to save, but the old error no longer applies.
                else setErrors((current) => ({ ...current, mediaRoot: undefined }));
                return undefined;
              }}
              after={inShell ? <Button onClick={browseMediaRoot}>Browse…</Button> : null}
            />
            <SwitchRow
              label="Group a post's files"
              checked={settings.groupPosts}
              onChange={(next) => void save("groupPosts", { groupPosts: next })}
              saved={saved === "groupPosts"}
              info="Shows a post's photos and videos as one tile. X, Instagram, TikTok and Pixiv."
              {...failure("groupPosts")}
            />
            <SwitchRow
              label="Remove empty accounts"
              checked={settings.removeEmptyAccounts}
              onChange={(next) => void save("removeEmptyAccounts", { removeEmptyAccounts: next })}
              saved={saved === "removeEmptyAccounts"}
              {...failure("removeEmptyAccounts", "Deleting its last file moves the folder to the Recycle Bin.")}
            />
          </Group>

          {glass ? <GlassSettingsGroup /> : null}

          <Group
            title="Sign-in"
            info="Sign in to a site in this browser first. gallery-dl reads its cookies on every run."
          >
            <Row label="Cookies from" saved={saved === "cookies"} {...failure("cookies")}>
              <Select<CookieBrowser>
                label="Cookies from"
                value={settings.cookies.browser}
                onChange={(browser) => {
                  setCookieCheck(null);
                  void save("cookies", { cookies: { ...settings.cookies, browser } });
                }}
                options={[
                  { value: "firefox", label: "Firefox" },
                  { value: "chrome", label: "Chrome" },
                  { value: "edge", label: "Edge" },
                  { value: "none", label: "None" },
                ]}
              />
            </Row>
            <DraftRow
              wide
              label="Browser profile"
              placeholder="default"
              value={settings.cookies.profile ?? ""}
              error={errors.profile}
              hint="Leave empty for the default profile."
              saved={saved === "profile"}
              onCommit={(profile) => {
                if (profile === (settings.cookies.profile ?? "")) return;
                // The last verdict was about the other profile.
                setCookieCheck(null);
                void save("profile", { cookies: { ...settings.cookies, profile: profile.trim() || undefined } });
              }}
            />
            {settings.cookies.browser === "none" ? null : (
              <Row
                label="x.com sign-in"
                hint={
                  <span role="status" className={cn("block", COOKIE_STATUS.find((s) => s.value === cookieStatus)?.tone)}>
                    {/* As tall as the longest from the start, so a check's advice moves nothing below. */}
                    <StackedText
                      current={cookieStatus}
                      options={COOKIE_STATUS.map(({ value, text }) => ({
                        value,
                        text: (value === "signedOut" || value === "unreadable" ? cookieNotice(value, cookieLabels) : null) ?? text,
                      }))}
                    />
                  </span>
                }
              >
                <Button loading={checkingCookies} onClick={onCheckCookies}>
                  Check cookies
                </Button>
              </Row>
            )}
          </Group>

          <BackupSettings />

          {inShell ? (
            <Group title="Window">
              <StartWithWindows shell={shell} />
              <SwitchRow
                label="Keep grabberX in the tray when the window closes"
                checked={settings.closeToTray}
                onChange={(next) => void save("closeToTray", { closeToTray: next })}
                saved={saved === "closeToTray"}
                {...failure(
                  "closeToTray",
                  settings.closeToTray
                    ? "Closing hides the window. Automatic updates and app updates keep working. Quit from the tray icon."
                    : "Closing quits grabberX. Automatic updates and app updates wait until you open it again.",
                )}
              />
            </Group>
          ) : null}

          <Group title="About">
            {inShell ? <AppUpdate shell={shell} version={appVersion} /> : <Row label={<AppName version={appVersion} />} />}
            {inShell ? (
              <Row label="Logs">
                <Button onClick={() => void shell?.openLogs()}>Open the logs folder</Button>
              </Row>
            ) : null}
            {/* The installer ships gallery-dl (GPL-2.0), so its source is linked here (docs/PACKAGING.md). */}
            <Row label="gallery-dl">
              <a href="https://github.com/mikf/gallery-dl" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
                Source code
              </a>
            </Row>
          </Group>
        </Panel>

        <Panel id="downloads" current={tab}>
          <Group title="New downloads">
            <Row label="Media" saved={saved === "defaultMedia"} {...failure("defaultMedia")}>
              <Segmented
                label="Default media"
                size="sm"
                value={settings.defaultMedia}
                onChange={(value) => save("defaultMedia", { defaultMedia: value as Media })}
                options={MEDIA_OPTIONS}
              />
            </Row>
            <Row
              label="Runs at the same time"
              saved={saved === "concurrency"}
              info="Runs on the same site share its rate limit, so more at once can mean more waiting."
              {...failure("concurrency")}
            >
              <Segmented
                label="Runs at the same time"
                size="sm"
                value={String(settings.concurrency)}
                onChange={(value) => save("concurrency", { concurrency: Number(value) })}
                options={["1", "2", "3"]}
              />
            </Row>
            <DraftRow
              label="Runs kept in History"
              min={10}
              max={2000}
              hint="Older records and logs are deleted. Files stay."
              {...numberField("historyRetention")}
            />
            <DraftRow
              label="Keep free on the disk (GB)"
              min={0}
              max={1000}
              step="any"
              hint="With less, downloads wait or stop. 0 turns it off."
              {...numberField("minFreeGB")}
            />
          </Group>

          <AutomaticUpdatesForm initial={settings} />

          <Group title="Captions" info="A post's text, date and link, kept in grabberX's own data. Search finds posts by them, and Details shows them.">
            <SwitchRow
              label="Save captions"
              checked={settings.saveCaptions}
              onChange={(next) => void save("saveCaptions", { saveCaptions: next })}
              saved={saved === "saveCaptions"}
              info="Every download keeps the words of its posts. No extra files in your folders."
              {...failure("saveCaptions")}
            />
            <CaptionFillRow />
          </Group>

          <Group title="Stories">
            <Row label="Stories in updates" info={STORY_UPDATE_INFO} saved={saved === "storyUpdates"} {...failure("storyUpdates", STORY_UPDATE_HINTS[settings.storyUpdates])}>
              <Select
                label="Stories in updates"
                value={settings.storyUpdates}
                onChange={(storyUpdates) => void save("storyUpdates", { storyUpdates })}
                options={STORY_UPDATES.map((value) => ({ value, label: STORY_UPDATE_LABELS[value] }))}
              />
            </Row>
          </Group>

          <Group
            title="Request limits"
            info="Make a private List on x.com, add your accounts to it and paste its address. Accounts that aren't on it are still checked one by one."
          >
            <SwitchRow
              label="Update quiet accounts less often"
              checked={settings.skipQuietAccounts}
              onChange={(next) => void save("skipQuietAccounts", { skipQuietAccounts: next })}
              saved={saved === "skipQuietAccounts"}
              info="Scheduled updates skip an account that rarely posts, for 14 days at most."
              {...failure("skipQuietAccounts")}
            />
            <DraftRow
              wide
              label="Check X accounts with a List"
              placeholder="x.com/i/lists/…"
              value={settings.xList}
              error={errors.xList}
              info="One List shows the new posts of everyone on it, so a check asks X far less often."
              saved={saved === "xList"}
              onCommit={(xList) => {
                if (xList.trim() !== settings.xList) void save("xList", { xList });
                else setErrors((current) => ({ ...current, xList: undefined }));
              }}
            />
          </Group>

          <div className="flex flex-col gap-2">
            <Group title="gallery-dl">
              <InputRow
                wide
                label="gallery-dl path"
                value={pathDraft}
                error={errors.galleryDlPath}
                hint="The standalone gallery-dl.exe."
                saved={saved === "galleryDlPath"}
                onChange={(event) => setPathDraft(event.target.value)}
                onBlur={() => {
                  // Left empty: put the saved path back.
                  if (pathDraft.trim() === "") setPathDraft(settings.galleryDlPath);
                  if (pathDraft.trim() !== "" && pathDraft !== settings.galleryDlPath) void save("galleryDlPath", { galleryDlPath: pathDraft });
                  else setErrors((current) => ({ ...current, galleryDlPath: undefined }));
                }}
              />
              <Row
                label="Version"
                hint={installed ? `gallery-dl ${installed}` : missing ? "Not found at this path." : "Reading the version…"}
              >
                <Button loading={checking} onClick={onCheck}>
                  Check path
                </Button>
                <Button loading={checkingUpdate} onClick={onCheckUpdate}>
                  Check for updates
                </Button>
              </Row>
            </Group>
            {check ? <Notice tone={check.tone}>{check.text}</Notice> : null}
            {update ? (
              // Under the result, not beside "Check for updates": a button arriving in that row moved the two already there.
              <Notice
                tone={update.tone}
                action={
                  update.canUpdate ? (
                    <Button variant="primary" loading={updating} onClick={onUpdate}>
                      Update now
                    </Button>
                  ) : undefined
                }
              >
                {update.text}
              </Notice>
            ) : null}
          </div>
        </Panel>

        <Panel id="motion" current={tab}>
          {motionSlot}
        </Panel>

        <Panel id="phones" current={tab}>
          {mobileSlot}
        </Panel>

        <Panel id="storage" current={tab}>
          {storageSlot}
        </Panel>

        <Panel id="drive" current={tab}>
          {driveSlot}
        </Panel>
      </div>
    </SettingsTabContext>
  );
}
