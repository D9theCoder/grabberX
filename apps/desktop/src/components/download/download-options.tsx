"use client";

import type { ReactNode } from "react";
import { InputRow, Row } from "@/components/ui/group";
import { Select } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { AT_ONCE_CHOICES, atOnceIndex } from "@grabberx/shared/lib/at-once";
import type { Advanced, CookieBrowser } from "@grabberx/shared/lib/spec";

interface DownloadOptionsProps {
  advanced: Advanced;
  onChange: (patch: Partial<Advanced>) => void;
  cookiesDefault: Advanced["cookies"];
  supportsSize: boolean;
  isX: boolean;
  /** Why this site or layout cannot download in parallel; null when it can. */
  parallelBlock: string | null;
  folder: string;
  folderError?: string;
  onFolderChange: (value: string) => void;
  caughtUp: boolean;
  caughtUpChanged: boolean;
  onCaughtUpChange: (value: boolean) => void;
  onCaughtUpReset: () => void;
}

const SWITCH_ROW = "min-h-11.5 px-3.5";

function Reset({ onReset }: { onReset: () => void }) {
  return (
    <span>
      Changed ·{" "}
      <button type="button" onClick={onReset} className="text-link hover:underline">
        Reset
      </button>
    </span>
  );
}

function hintWith(text: ReactNode, changed: boolean, onReset: () => void): ReactNode {
  if (!changed) return text;
  return (
    <>
      {text} <Reset onReset={onReset} />
    </>
  );
}

function parseNumber(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Every setting a run can take beyond account, media and dates, one row each. */
export function DownloadOptions(props: DownloadOptionsProps) {
  const { advanced, onChange, parallelBlock } = props;
  const parallel = parallelBlock === null ? (advanced.parallel ?? 1) : 1;

  const numberRow = (key: "sleepRequest" | "sleep" | "sleep429" | "retries" | "range", label: string, hint: string, placeholder: string) => (
    <InputRow
      type="number"
      min={0}
      inputMode="decimal"
      label={label}
      placeholder={placeholder}
      value={advanced[key] ?? ""}
      onChange={(event) => onChange({ [key]: parseNumber(event.target.value) })}
      hint={hintWith(hint, advanced[key] !== undefined, () => onChange({ [key]: undefined }))}
    />
  );
  const textRow = (key: "filesizeMin" | "filesizeMax" | "limitRate" | "proxy", label: string, hint: string, placeholder: string, wide?: boolean) => (
    <InputRow
      wide={wide}
      label={label}
      placeholder={placeholder}
      value={advanced[key] ?? ""}
      onChange={(event) => onChange({ [key]: event.target.value.trim() === "" ? undefined : event.target.value })}
      hint={hintWith(hint, Boolean(advanced[key]), () => onChange({ [key]: undefined }))}
    />
  );

  return (
    <div className="[&>*+*]:border-t [&>*+*]:border-line">
      {props.supportsSize ? (
        <Row label="Image size" hint="Original is the full file that was uploaded.">
          <Select
            label="Image size"
            value={advanced.imageSize}
            onChange={(imageSize) => onChange({ imageSize })}
            options={[
              { value: "orig", label: "Original" },
              { value: "large", label: "Large" },
              { value: "medium", label: "Medium" },
            ]}
          />
        </Row>
      ) : null}
      {props.isX ? (
        <>
          <Switch
            className={SWITCH_ROW}
            label="Include retweets"
            checked={advanced.retweets}
            changed={advanced.retweets !== false}
            onReset={() => onChange({ retweets: false })}
            onChange={(retweets) => onChange({ retweets })}
          />
          <Switch
            className={SWITCH_ROW}
            label="Include replies"
            checked={advanced.replies}
            changed={advanced.replies !== true}
            onReset={() => onChange({ replies: true })}
            onChange={(replies) => onChange({ replies })}
          />
        </>
      ) : null}
      <Switch
        className={SWITCH_ROW}
        label="Stop when caught up"
        hint="Stops after 20 files in a row are already saved."
        checked={props.caughtUp}
        changed={props.caughtUpChanged}
        onReset={props.onCaughtUpReset}
        onChange={props.onCaughtUpChange}
      />
      <Row
        label="Parallel downloads"
        hint={hintWith(
          parallelBlock ?? "Each one is a process of its own that lists the whole profile and uses memory.",
          parallelBlock === null && advanced.parallel !== undefined,
          () => onChange({ parallel: undefined }),
        )}
      >
        <div className="w-40">
          <Slider
            label="Parallel downloads"
            valueText={String(parallel)}
            max={AT_ONCE_CHOICES.length - 1}
            value={atOnceIndex(parallel)}
            disabled={parallelBlock !== null}
            onChange={(index) => onChange({ parallel: index === 0 ? undefined : AT_ONCE_CHOICES[index] })}
          />
        </div>
        {/* As wide as its longest number, so the slider never moves. */}
        <span className="w-8 text-right text-small text-ink-2 tabular-nums">{parallel}</span>
      </Row>
      <Switch
        className={SWITCH_ROW}
        label="Save metadata"
        hint="Writes a .json file beside each file."
        checked={advanced.writeMetadata}
        changed={advanced.writeMetadata}
        onReset={() => onChange({ writeMetadata: false })}
        onChange={(writeMetadata) => onChange({ writeMetadata })}
      />
      <Switch
        className={SWITCH_ROW}
        label="Overwrite existing files"
        hint="Downloads everything again and replaces what is on disk."
        hintTone="danger"
        checked={advanced.noSkip}
        changed={advanced.noSkip}
        onReset={() => onChange({ noSkip: false })}
        onChange={(noSkip) => onChange({ noSkip })}
      />
      <Row
        label="Cookies from"
        hint={advanced.cookies.browser === props.cookiesDefault.browser ? undefined : `Settings use ${props.cookiesDefault.browser}.`}
      >
        <Select<CookieBrowser>
          label="Cookies from"
          value={advanced.cookies.browser}
          onChange={(browser) => onChange({ cookies: { ...advanced.cookies, browser } })}
          options={[
            { value: "firefox", label: "Firefox" },
            { value: "chrome", label: "Chrome" },
            { value: "edge", label: "Edge" },
            { value: "none", label: "None" },
          ]}
        />
      </Row>
      {textRow("filesizeMin", "Min file size", "For example 200k or 5M.", "none")}
      {textRow("filesizeMax", "Max file size", "For example 200k or 5M.", "none")}
      {numberRow("sleepRequest", "Wait between pages (s)", "The only setting that helps against rate limits.", "0")}
      {numberRow("sleep", "Wait between files (s)", "Slows downloads, not page loading.", "0")}
      {numberRow("sleep429", "Wait after rate limit (s)", "Empty uses the gallery-dl default.", "default")}
      {numberRow("retries", "Retries", "Empty uses 4.", "4")}
      {textRow("limitRate", "Bandwidth cap", "For example 2M.", "none")}
      {numberRow("range", "Only the newest files", "Useful for a quick test.", "all")}
      <InputRow
        wide
        label="Folder name"
        placeholder="account name"
        value={props.folder}
        error={props.folderError}
        hint="Needed for names the app uses itself."
        onChange={(event) => props.onFolderChange(event.target.value)}
      />
      {textRow("proxy", "Proxy", "For example http://127.0.0.1:8080.", "none", true)}
    </div>
  );
}
