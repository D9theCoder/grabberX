"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ReactNode } from "react";
import { BackIcon } from "@/components/icons";
import { PHONE_HEADER, TEXT_BUTTON } from "@/components/mobile/phone/account-screen";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import { phoneAct, usePhoneAccess } from "@/components/mobile/phone/use-phone-access";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { TextField } from "@/components/ui/text-field";
import { DEVICE_PERMISSION_ORDER, PHONE_PERMISSION_LABEL, phoneForbiddenMessage } from "@/lib/mobile-actions";
import type { PhoneAction } from "@/lib/mobile-actions";
import { OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@/lib/offline";
import type { OfflineQuality } from "@/lib/offline";
import type { ScheduleSettings } from "@/lib/schedule";
import type { CookieBrowser, Media } from "@/lib/spec";

export interface PhoneSettingsValues {
  cookies: { browser: CookieBrowser; profile?: string };
  defaultMedia: Media;
  historyRetention: number;
  concurrency: number;
  schedule: ScheduleSettings;
}

export interface PhoneOfflineValues {
  enabled: boolean;
  quality: OfflineQuality;
  phoneBudgetMB: number;
  pcCacheMB: number;
  onlyWhenPluggedIn: boolean;
}

type SectionId = "downloads" | "runs" | "schedule" | "offline";

function Section({ title, status, children }: { title: string; status?: { tone: "info" | "danger"; text: string }; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 border-t border-line pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="m-0 text-title">{title}</h2>
        {status?.tone === "info" ? <span className="motion-fade-in text-small text-ink-2">{status.text}</span> : null}
      </div>
      {status?.tone === "danger" ? <Notice tone="danger">{status.text}</Notice> : null}
      {children}
    </section>
  );
}

/** A segmented control carries its name only for screen readers; here it needs one on screen too. */
function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span aria-hidden="true" className="text-label text-ink">
        {label}
      </span>
      {children}
    </div>
  );
}

/** Reads a number field on blur; an empty or unchanged field saves nothing. */
function numberOf(raw: string): number | null {
  const value = Number(raw.trim());
  return raw.trim() !== "" && Number.isInteger(value) ? value : null;
}

/**
 * The PC's settings a phone may change, each saved as it changes, as on the desktop Settings page. Paths on the PC,
 * pairing and the phones' switches stay on the PC.
 */
export function PhoneSettingsScreen({ settings, offline }: { settings: PhoneSettingsValues; offline: PhoneOfflineValues }) {
  const router = useRouter();
  const { access, loaded } = usePhoneAccess();
  const editable = access.canChangeSettings;
  const [status, setStatus] = useState<Partial<Record<SectionId, { tone: "info" | "danger"; text: string }>>>({});
  const [profile, setProfile] = useState(settings.cookies.profile ?? "");
  const [retention, setRetention] = useState(String(settings.historyRetention));
  const [time, setTime] = useState(settings.schedule.frequency.kind === "daily" ? settings.schedule.frequency.time : "03:00");
  const [hours, setHours] = useState(settings.schedule.frequency.kind === "everyHours" ? String(settings.schedule.frequency.hours) : "24");
  const [phoneBudget, setPhoneBudget] = useState(String(offline.phoneBudgetMB));
  const [pcCache, setPcCache] = useState(String(offline.pcCacheMB));

  async function save(section: SectionId, action: PhoneAction) {
    setStatus((current) => ({ ...current, [section]: undefined }));
    const result = await phoneAct(action);
    setStatus((current) => ({ ...current, [section]: result.ok ? { tone: "info", text: "Saved" } : { tone: "danger", text: result.error } }));
    if (result.ok) router.refresh();
  }
  const saveSettings = (section: SectionId, patch: Partial<PhoneSettingsValues>) => void save(section, { action: "settings.save", patch });
  const saveOffline = (patch: Partial<PhoneOfflineValues>) => void save("offline", { action: "offline.save", patch });
  const schedule = settings.schedule;

  return (
    <main className={TAB_BAR_SPACE}>
      <div className={`${PHONE_HEADER} justify-between`}>
        <Link href="/m" className={TEXT_BUTTON}>
          <BackIcon className="size-6" />
          Library
        </Link>
      </div>
      <div className="mx-auto flex max-w-xl flex-col gap-6 px-4 pb-8">
        <div className="flex flex-col">
          <h1 className="m-0 text-display">Settings</h1>
          <p className="mt-0.5 mb-0 text-small text-ink-2">The PC&apos;s settings. A change applies on the PC at once.</p>
        </div>
        {loaded && !editable ? <Notice tone="info">{phoneForbiddenMessage("canChangeSettings")}</Notice> : null}

        <Section title="Downloads" status={status.downloads}>
          <Labelled label="Default media">
            <Segmented
              label="Default media"
              options={[
                { value: "images", label: "Images" },
                { value: "videos", label: "Videos" },
                { value: "all", label: "All" },
              ]}
              value={settings.defaultMedia}
              onChange={(value) => editable && saveSettings("downloads", { defaultMedia: value as Media })}
              className={editable ? undefined : "pointer-events-none opacity-60"}
            />
          </Labelled>
          <Labelled label="Cookies from">
            <Segmented
              label="Cookies from"
              columns={4}
              options={[
                { value: "firefox", label: "Firefox" },
                { value: "chrome", label: "Chrome" },
                { value: "edge", label: "Edge" },
                { value: "none", label: "None" },
              ]}
              value={settings.cookies.browser}
              onChange={(value) => editable && saveSettings("downloads", { cookies: { ...settings.cookies, browser: value as CookieBrowser } })}
              className={editable ? undefined : "pointer-events-none opacity-60"}
            />
          </Labelled>
          <TextField
            label="Browser profile"
            hint="Optional. Leave empty for the default profile."
            mono
            value={profile}
            disabled={!editable}
            onChange={(event) => setProfile(event.target.value)}
            onBlur={() => {
              const next = profile.trim();
              if (next !== (settings.cookies.profile ?? "")) {
                saveSettings("downloads", { cookies: next ? { browser: settings.cookies.browser, profile: next } : { browser: settings.cookies.browser } });
              }
            }}
          />
        </Section>

        <Section title="Runs" status={status.runs}>
          <Labelled label="Runs at the same time">
            <Segmented
              label="Runs at the same time"
              options={["1", "2", "3"]}
              value={String(settings.concurrency)}
              onChange={(value) => editable && saveSettings("runs", { concurrency: Number(value) })}
              className={editable ? undefined : "pointer-events-none opacity-60"}
            />
          </Labelled>
          <TextField
            label="History retention (runs)"
            hint="Older run records and logs are deleted. Downloaded files are never touched."
            inputMode="numeric"
            value={retention}
            disabled={!editable}
            onChange={(event) => setRetention(event.target.value)}
            onBlur={() => {
              const value = numberOf(retention);
              if (value !== null && value !== settings.historyRetention) saveSettings("runs", { historyRetention: value });
            }}
          />
        </Section>

        <Section title="Automatic updates" status={status.schedule}>
          <Switch
            label="Automatic updates"
            hint="Checks every account that isn't paused for new files on a schedule, while grabberX runs on the PC."
            checked={schedule.enabled}
            disabled={!editable}
            onChange={(enabled) => saveSettings("schedule", { schedule: { ...schedule, enabled } })}
          />
          {schedule.enabled ? (
            <>
              <Segmented
                label="Frequency"
                options={[
                  { value: "daily", label: "Every day" },
                  { value: "everyHours", label: "Every few hours" },
                ]}
                value={schedule.frequency.kind}
                onChange={(kind) =>
                  editable &&
                  saveSettings("schedule", {
                    schedule: {
                      ...schedule,
                      frequency: kind === "daily" ? { kind: "daily", time } : { kind: "everyHours", hours: numberOf(hours) ?? 24 },
                    },
                  })
                }
                className={editable ? undefined : "pointer-events-none opacity-60"}
              />
              {schedule.frequency.kind === "daily" ? (
                <TextField
                  label="Time"
                  type="time"
                  value={time}
                  disabled={!editable}
                  onChange={(event) => setTime(event.target.value)}
                  onBlur={() => {
                    if (schedule.frequency.kind === "daily" && time !== schedule.frequency.time) {
                      saveSettings("schedule", { schedule: { ...schedule, frequency: { kind: "daily", time } } });
                    }
                  }}
                />
              ) : (
                <TextField
                  label="Hours between updates"
                  hint="1 to 168."
                  inputMode="numeric"
                  value={hours}
                  disabled={!editable}
                  onChange={(event) => setHours(event.target.value)}
                  onBlur={() => {
                    const value = numberOf(hours);
                    if (value !== null && schedule.frequency.kind === "everyHours" && value !== schedule.frequency.hours) {
                      saveSettings("schedule", { schedule: { ...schedule, frequency: { kind: "everyHours", hours: value } } });
                    }
                  }}
                />
              )}
            </>
          ) : null}
          <p className="m-0 text-small text-ink-2">To pause one account, open it and choose Pause automatic updates in its ⋯ menu.</p>
        </Section>

        <Section title="Offline on phones" status={status.offline}>
          <Switch
            label="Allow offline sync on paired phones"
            hint="The PC prepares smaller copies of your library, newest first, and paired phones collect them when online."
            checked={offline.enabled}
            disabled={!editable}
            onChange={(enabled) => saveOffline({ enabled })}
          />
          <Labelled label="Offline copy quality">
            <Segmented
              label="Offline copy quality"
              options={OFFLINE_QUALITIES.map((value) => ({ value, label: OFFLINE_QUALITY_SPECS[value].label }))}
              value={offline.quality}
              onChange={(value) => editable && saveOffline({ quality: value as OfflineQuality })}
              className={editable ? undefined : "pointer-events-none opacity-60"}
            />
          </Labelled>
          <p className="-mt-2 mb-0 text-small text-ink-2">{OFFLINE_QUALITY_SPECS[offline.quality].blurb}</p>
          <TextField
            label="Phone storage limit (MB)"
            hint="500–50,000 MB. The phone keeps the newest files that fit, so this decides how many copies it gets."
            inputMode="numeric"
            value={phoneBudget}
            disabled={!editable}
            onChange={(event) => setPhoneBudget(event.target.value)}
            onBlur={() => {
              const value = numberOf(phoneBudget);
              if (value !== null && value !== offline.phoneBudgetMB) saveOffline({ phoneBudgetMB: value });
            }}
          />
          <TextField
            label="PC cache limit (MB)"
            hint="256–100,000 MB. Copies stop at the smaller of this and the phone limit."
            inputMode="numeric"
            value={pcCache}
            disabled={!editable}
            onChange={(event) => setPcCache(event.target.value)}
            onBlur={() => {
              const value = numberOf(pcCache);
              if (value !== null && value !== offline.pcCacheMB) saveOffline({ pcCacheMB: value });
            }}
          />
          <Switch
            label="Only prepare while plugged in"
            hint="Pauses preparing while a laptop is on battery. Desktop PCs always count as plugged in."
            checked={offline.onlyWhenPluggedIn}
            disabled={!editable}
            onChange={(onlyWhenPluggedIn) => saveOffline({ onlyWhenPluggedIn })}
          />
        </Section>

        <section className="flex flex-col gap-2 border-t border-line pt-4">
          <h2 className="m-0 text-title">This phone</h2>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {DEVICE_PERMISSION_ORDER.map((permission) => (
              <li key={permission} className="flex items-center justify-between gap-3 text-body">
                <span>{PHONE_PERMISSION_LABEL[permission]}</span>
                <span className={access[permission] ? "font-semibold" : "text-ink-2"}>{access[permission] ? "On" : "Off"}</span>
              </li>
            ))}
          </ul>
          <p className="m-0 text-small text-ink-2">
            Turn these on or off on the PC in Settings → Mobile gallery. The gallery-dl path, the media folder and pairing are
            changed there too.
          </p>
        </section>
      </div>
      <PhoneTabs current="library" />
    </main>
  );
}
