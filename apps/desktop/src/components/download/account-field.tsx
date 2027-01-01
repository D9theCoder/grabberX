"use client";

import { SiteTag } from "@/components/site-tag";
import { albumName, isAlbumNamed } from "@grabberx/shared/lib/album-name";
import { Autocomplete } from "@base-ui/react/autocomplete";
import type { ReactNode } from "react";
import type { LibraryAccount } from "@/components/download/use-library-accounts";
import { SearchIcon } from "@/components/icons";
import { CoverPicture } from "@/components/library-cover";
import { usePane } from "@/components/ui/glass";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { formatCount } from "@grabberx/shared/lib/format";
import { SITES, siteDef } from "@grabberx/shared/lib/sites";
import type { SiteId } from "@grabberx/shared/lib/spec";

const SUGGESTIONS = 6;

interface AccountFieldProps {
  site: SiteId;
  value: string;
  accounts: readonly LibraryAccount[];
  /** What the library says about the typed account. */
  hint?: ReactNode;
  error?: string;
  onSite: (site: SiteId) => void;
  onInput: (raw: string) => void;
  onPick: (account: LibraryAccount) => void;
}

/** The one large field of the Download page: the account or link, its site, and matches from the library. */
export function AccountField({ site, value, accounts, hint, error, onSite, onInput, onPick }: AccountFieldProps) {
  const pane = usePane();
  const definition = siteDef(site);
  const isUrl = site === "url";
  const needle = value.trim().toLowerCase();
  // An exact name needs no list; a link cannot be recovered from a folder name.
  const matches =
    needle && !accounts.some((account) => account.folder.toLowerCase() === needle)
      ? accounts
          .filter((account) => account.site !== "url" && isAlbumNamed(account, needle))
          .slice(0, SUGGESTIONS)
      : [];
  const message = error ?? hint;

  return (
    <div className="flex flex-col gap-1.5">
      <Autocomplete.Root
        items={matches}
        mode="none"
        value={value}
        itemToStringValue={(account: LibraryAccount) => account.folder}
        onValueChange={(next, details) => {
          if (details.reason !== "item-press") onInput(next);
        }}
      >
        <Autocomplete.InputGroup
          data-search-field
          className={cn(
            "flex h-13 items-center gap-2.5 rounded-[14px] bg-surface dark:bg-paper pr-2.5 pl-4 shadow-[0_2px_14px_rgb(0_0_0/0.08),0_0_0_1px_var(--color-line)] transition-shadow duration-press",
            "focus-within:shadow-[0_2px_14px_rgb(0_0_0/0.08),0_0_0_3px_var(--color-focus)]",
            error && "shadow-[0_0_0_2px_var(--color-danger)]",
          )}
        >
          <SearchIcon className="size-4.5 flex-none text-ink-2" />
          {definition.prefix && value && !value.includes("/") ? (
            <span aria-hidden="true" className="-mr-2 text-[17px] text-ink-2">
              {definition.prefix}
            </span>
          ) : null}
          <Autocomplete.Input
            aria-label={isUrl ? "Page URL" : "Account"}
            aria-invalid={error ? true : undefined}
            aria-describedby={message ? "account-hint" : undefined}
            placeholder={isUrl ? "Link" : "Username or link"}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-[17px] text-ink outline-none placeholder:text-ink-2"
          />
          {definition.beta ? <span className="flex-none text-small text-ink-2">beta</span> : null}
          <Select
            label="Site"
            value={site}
            onChange={onSite}
            options={SITES.map((entry) => ({ value: entry.id, label: entry.label }))}
          />
        </Autocomplete.InputGroup>
        {matches.length > 0 ? (
          <Autocomplete.Portal container={pane}>
            <Autocomplete.Positioner sideOffset={8} className="z-[60] outline-none">
              <Autocomplete.Popup data-glass="menu" className="w-(--anchor-width) rounded-lg bg-surface p-1.25 text-ink shadow-float outline-none">
                <Autocomplete.List>
                  {(account: LibraryAccount) => (
                    <Autocomplete.Item
                      key={account.folder}
                      value={account}
                      data-menu-item
                      onClick={() => onPick(account)}
                      className="group flex min-h-10.5 cursor-default items-center gap-3 rounded-sm px-2.5 outline-none data-highlighted:bg-primary data-highlighted:text-on-primary"
                    >
                      <span className="relative size-7.5 flex-none overflow-hidden rounded-sm bg-fill">
                        {account.cover ? <CoverPicture account={account.folder} item={account.cover} size={240} /> : null}
                      </span>
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span className="min-w-0 truncate">{albumName(account)}</span>
                        <SiteTag album={account} />
                      </span>
                      <span className="flex-none text-small text-ink-2 group-data-highlighted:text-on-primary">
                        {account.files === undefined ? "" : `${formatCount(account.files)} ${account.files === 1 ? "file" : "files"}`}
                      </span>
                    </Autocomplete.Item>
                  )}
                </Autocomplete.List>
              </Autocomplete.Popup>
            </Autocomplete.Positioner>
          </Autocomplete.Portal>
        ) : null}
      </Autocomplete.Root>
      {/* Always one line: the library's answer arrives after typing stops, and must not push the form down. */}
      <p id="account-hint" aria-live="polite" className={cn("m-0 min-h-4 px-4 text-small", error ? "text-danger" : "text-ink-2")}>
        {message}
      </p>
    </div>
  );
}
