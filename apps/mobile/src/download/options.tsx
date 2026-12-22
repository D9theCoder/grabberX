/** Every setting a run can take beyond account, media and dates, one row each. */
import { atOnceChoices } from "@grabberx/shared/lib/at-once";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { Advanced, CookieBrowser } from "@grabberx/shared/lib/spec";
import { changeAdvanced } from "../core/download-form";
import type { DerivedForm, DownloadForm, RunDefaults } from "../core/download-form";
import { AtOnceRow, Disclosure, FieldRow, SelectRow, SwitchRow } from "../ui/group";

export const BROWSERS: { value: CookieBrowser; label: string }[] = [
  { value: "firefox", label: "Firefox" },
  { value: "chrome", label: "Chrome" },
  { value: "edge", label: "Edge" },
  { value: "none", label: "None" },
];

type NumberKey = "sleepRequest" | "sleep" | "sleep429" | "retries" | "range";
type TextKey = "filesizeMin" | "filesizeMax" | "limitRate" | "proxy";

export function DownloadOptions({
  form,
  derived,
  defaults,
  here = false,
  mostParallel,
  onChange,
}: {
  form: DownloadForm;
  derived: DerivedForm;
  defaults: RunDefaults;
  /** This phone does it: without the settings that are about the PC, its browser and its folders. */
  here?: boolean;
  /** How many processes the PC takes for one download. */
  mostParallel: number;
  onChange: (change: (current: DownloadForm) => DownloadForm) => void;
}) {
  const { advanced, site } = form.spec;
  const set = (patch: Partial<Advanced>) => onChange((current) => changeAdvanced(current, patch));

  const numberRow = (key: NumberKey, label: string, hint: string, placeholder: string) => (
    <FieldRow
      key={key}
      label={label}
      hint={hint}
      placeholder={placeholder}
      keyboard="decimal-pad"
      value={advanced[key] === undefined ? "" : String(advanced[key])}
      onChange={(raw) => {
        const value = Number(raw.replace(",", "."));
        set({ [key]: raw.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : undefined });
      }}
      onReset={advanced[key] !== undefined ? () => set({ [key]: undefined }) : null}
    />
  );
  const textRow = (key: TextKey, label: string, hint: string, placeholder: string, wide?: boolean) => (
    <FieldRow
      key={key}
      wide={wide}
      label={label}
      hint={hint}
      placeholder={placeholder}
      value={advanced[key] ?? ""}
      onChange={(raw) => set({ [key]: raw.trim() === "" ? undefined : raw })}
      onReset={advanced[key] ? () => set({ [key]: undefined }) : null}
    />
  );

  return (
    <Disclosure label="Options" summary={derived.changed > 0 ? `${derived.changed} changed` : "Defaults"}>
      {siteDef(site).supportsSize ? (
        <SelectRow
          label="Image size"
          hint="Original is the full file that was uploaded."
          value={advanced.imageSize}
          options={[
            { value: "orig", label: "Original" },
            { value: "large", label: "Large" },
            { value: "medium", label: "Medium" },
          ]}
          onChange={(imageSize) => set({ imageSize })}
        />
      ) : null}
      {site === "x" ? (
        <SwitchRow
          label="Include retweets"
          value={advanced.retweets}
          onChange={(retweets) => set({ retweets })}
          onReset={advanced.retweets ? () => set({ retweets: false }) : null}
        />
      ) : null}
      {site === "x" ? (
        <SwitchRow
          label="Include replies"
          value={advanced.replies}
          onChange={(replies) => set({ replies })}
          onReset={!advanced.replies ? () => set({ replies: true }) : null}
        />
      ) : null}
      <SwitchRow
        label="Stop when caught up"
        hint="Stops after 20 files in a row are already saved."
        value={derived.caughtUp}
        onChange={(value) => onChange((current) => ({ ...current, caughtUpChoice: value }))}
        onReset={derived.caughtUpChanged ? () => onChange((current) => ({ ...current, caughtUpChoice: null })) : null}
      />
      {here ? null : <AtOnceRow
        label="Parallel downloads"
        hint={derived.parallelBlock ?? "Each one is a process of its own on the PC that lists the whole profile and uses memory."}
        value={derived.parallelBlock === null ? (advanced.parallel ?? 1) : 1}
        choices={atOnceChoices(mostParallel)}
        disabled={derived.parallelBlock !== null}
        onChange={(parallel) => set({ parallel: parallel === 1 ? undefined : parallel })}
        onReset={derived.parallelBlock === null && advanced.parallel !== undefined ? () => set({ parallel: undefined }) : null}
      />}
      {here ? null : <SwitchRow
        label="Save metadata"
        hint="Writes a .json file beside each file."
        value={advanced.writeMetadata}
        onChange={(writeMetadata) => set({ writeMetadata })}
        onReset={advanced.writeMetadata ? () => set({ writeMetadata: false }) : null}
      />}
      <SwitchRow
        label="Overwrite existing files"
        hint="Downloads everything again and replaces what is on disk."
        tone="danger"
        value={advanced.noSkip}
        onChange={(noSkip) => set({ noSkip })}
        onReset={advanced.noSkip ? () => set({ noSkip: false }) : null}
      />
      {here ? null : <SelectRow
        label="Cookies from"
        hint={advanced.cookies.browser === defaults.cookies.browser ? null : `Settings use ${defaults.cookies.browser}.`}
        value={advanced.cookies.browser}
        options={BROWSERS}
        onChange={(browser) => set({ cookies: { ...advanced.cookies, browser } })}
      />}
      {textRow("filesizeMin", "Min file size", "For example 200k or 5M.", "none")}
      {textRow("filesizeMax", "Max file size", "For example 200k or 5M.", "none")}
      {numberRow("sleepRequest", "Wait between pages (s)", "The only setting that helps against rate limits.", "0")}
      {numberRow("sleep", "Wait between files (s)", "Slows downloads, not page loading.", "0")}
      {numberRow("sleep429", "Wait after rate limit (s)", "Empty uses the gallery-dl default.", "default")}
      {numberRow("retries", "Retries", "Empty uses 4.", "4")}
      {textRow("limitRate", "Bandwidth cap", "For example 2M.", "none")}
      {numberRow("range", "Only the newest files", "Useful for a quick test.", "all")}
      <FieldRow
        wide
        label="Folder name"
        placeholder="account name"
        hint="Needed for names the app uses itself."
        error={derived.folderError}
        value={form.folder}
        onChange={(folder) => onChange((current) => ({ ...current, folder }))}
      />
      {textRow("proxy", "Proxy", "For example http://127.0.0.1:8080.", "none", true)}
    </Disclosure>
  );
}
