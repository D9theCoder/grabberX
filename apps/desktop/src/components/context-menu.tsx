"use client";

import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { BackIcon, CopyIcon, ForwardIcon, ReloadIcon, SearchIcon } from "@/components/icons";
import { useGlass, useShadcn } from "@/components/look-provider";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from "@/components/shadcn/dropdown-menu";
import { usePresence } from "@/components/use-presence";
import { cn } from "@/lib/cn";
import { QUICK_JUMP_EVENT } from "@/lib/quick-jump";
import { requestRefresh } from "@/lib/refresh";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  /** An icon for Liquid Glass and shadcn, which have one on every item, where Classic shows none. */
  glassIcon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | "separator";

interface MenuState {
  x: number;
  y: number;
  label: string;
  entries: MenuEntry[];
}

type Point = { clientX: number; clientY: number; currentTarget?: EventTarget | null; target?: EventTarget | null };

interface ContextMenuApi {
  /** Opens the app menu at the pointer, or beside the element for a keyboard-opened menu. */
  open: (event: Point, label: string, entries: MenuEntry[]) => void;
}

const MenuContext = createContext<ContextMenuApi | null>(null);

const EDGE = 8;

/** Text fields keep the browser's own menu: cut, copy, paste and spelling belong there. */
function keepsNativeMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !== null;
}

/** A keyboard-opened menu (Menu key, Shift+F10) reports 0,0 or the element's corner; anchor it to the element instead. */
function anchorOf(event: Point): { x: number; y: number } {
  const element = (event.currentTarget ?? event.target) as Element | null;
  if (event.clientX === 0 && event.clientY === 0 && element instanceof Element) {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + Math.min(24, rect.width / 2), y: rect.top + Math.min(24, rect.height / 2) };
  }
  return { x: event.clientX, y: event.clientY };
}

export function useContextMenu(): ContextMenuApi {
  const api = useContext(MenuContext);
  if (!api) throw new Error("useContextMenu needs ContextMenuRoot.");
  return api;
}

function pageEntries(): MenuEntry[] {
  const selected = window.getSelection()?.toString() ?? "";
  const entries: MenuEntry[] = [];
  if (selected.trim() !== "") {
    entries.push(
      { label: "Copy", icon: <CopyIcon />, shortcut: "Ctrl+C", onSelect: () => void navigator.clipboard.writeText(selected) },
      "separator",
    );
  }
  entries.push(
    { label: "Back", icon: <BackIcon />, shortcut: "Alt+←", onSelect: () => window.history.back() },
    { label: "Forward", icon: <ForwardIcon />, shortcut: "Alt+→", onSelect: () => window.history.forward() },
    { label: "Refresh", icon: <ReloadIcon />, shortcut: "F5", onSelect: requestRefresh },
  );
  if (window.location.pathname !== "/welcome") {
    entries.push("separator", { label: "Go to…", icon: <SearchIcon />, shortcut: "Ctrl+K", onSelect: () => window.dispatchEvent(new Event(QUICK_JUMP_EVENT)) });
  }
  return entries;
}

/** The entries between two separators. */
function groupsOf(entries: readonly MenuEntry[]): MenuItem[][] {
  const groups: MenuItem[][] = [[]];
  for (const entry of entries) {
    if (entry === "separator") groups.push([]);
    else groups.at(-1)!.push(entry);
  }
  return groups.filter((group) => group.length > 0);
}

/** shadcn's dropdown menu, hung from the point that was pressed. */
function PointMenu({ menu, onClose }: { menu: MenuState | null; onClose: () => void }) {
  // Kept while the menu fades out, so it never empties on the way.
  const [shown, setShown] = useState(menu);
  if (menu !== null && menu !== shown) setShown(menu);
  if (!shown) return null;
  const { x, y, label, entries } = shown;
  return (
    <DropdownMenu
      open={menu !== null}
      modal={false}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DropdownMenuContent aria-label={label} anchor={{ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }} sideOffset={2} finalFocus={false} className="w-auto max-w-80 min-w-52" onContextMenu={(event) => event.preventDefault()}>
        {groupsOf(entries).map((group, index) => (
          <Fragment key={group[0]!.label}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuGroup>
              {group.map((entry) => (
                <DropdownMenuItem
                  key={entry.label}
                  variant={entry.danger ? "destructive" : "default"}
                  disabled={entry.disabled}
                  onClick={() => {
                    onClose();
                    entry.onSelect();
                  }}
                >
                  {entry.icon ?? entry.glassIcon}
                  <span className="truncate">{entry.label}</span>
                  {entry.shortcut ? <DropdownMenuShortcut>{entry.shortcut}</DropdownMenuShortcut> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ContextMenuRoot({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  // The menu and where it stands, kept together so a closing menu fades out in place.
  const current = useMemo(() => (menu ? { menu, position } : null), [menu, position]);
  const shadcn = useShadcn();
  const panel = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setMenu(null);
    setPosition(null);
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, []);

  const open = useCallback((event: Point, label: string, entries: MenuEntry[]) => {
    if (entries.length === 0) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const { x, y } = anchorOf(event);
    setPosition(null);
    setMenu({ x, y, label, entries });
  }, []);

  const api = useMemo(() => ({ open }), [open]);

  // Everything nobody else handled: the page menu instead of the browser's. Listening on window runs after
  // React's own handlers (attached at the root), so a tile that opened its menu has already prevented default.
  useEffect(() => {
    function onContextMenu(event: MouseEvent) {
      if (event.defaultPrevented || keepsNativeMenu(event.target)) return;
      event.preventDefault();
      open(event, "Page", pageEntries());
    }
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, [open]);

  useLayoutEffect(() => {
    if (!menu || !panel.current) return;
    const { width, height } = panel.current.getBoundingClientRect();
    const left = menu.x + width + EDGE > window.innerWidth ? Math.max(EDGE, menu.x - width) : menu.x;
    const top = menu.y + height + EDGE > window.innerHeight ? Math.max(EDGE, menu.y - height) : menu.y;
    setPosition({ left, top });
  }, [menu]);

  // Focus moves in once the panel is placed and visible; a hidden element cannot take focus.
  useEffect(() => {
    if (position) panel.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [position]);

  useEffect(() => {
    // shadcn's menu closes itself, and is not in `panel`.
    if (!menu || shadcn) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node)) close();
    };
    const dismiss = () => close();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [menu, close, shadcn]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (event.key === "ArrowDown") next = items[(at + 1) % items.length];
    else if (event.key === "ArrowUp") next = items[(at - 1 + items.length) % items.length];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items.at(-1);
    else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      close();
      return;
    } else return;
    event.preventDefault();
    next?.focus();
  }

  const { shown } = usePresence(current, panel);
  const glass = useGlass();
  const items = shown?.menu.entries.map((entry, index) =>
    entry === "separator" ? (
      <div key={`separator-${index}`} role="separator" className="mx-2.5 my-1.25 h-px bg-line" />
    ) : (
      <button
        key={entry.label}
        type="button"
        role="menuitem"
        data-menu-item
        disabled={entry.disabled}
        onClick={() => {
          close();
          entry.onSelect();
        }}
        className={cn(
          "grid h-7 grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2 rounded-sm px-2 text-left text-label font-normal outline-none",
          "disabled:cursor-not-allowed disabled:bg-transparent disabled:text-ink-3",
          "[&_svg]:size-3.5",
          "enabled:hover:bg-primary enabled:hover:text-on-primary enabled:focus-visible:bg-primary enabled:focus-visible:text-on-primary",
          "enabled:hover:[&_kbd]:text-on-primary enabled:focus-visible:[&_kbd]:text-on-primary",
          entry.danger ? "text-danger" : "text-ink",
        )}
      >
        <span className="flex items-center">
          {entry.icon ?? <span className="hidden glass:flex">{entry.glassIcon}</span>}
        </span>
        <span className="truncate">{entry.label}</span>
        {entry.shortcut ? <kbd className="font-mono text-log text-ink-2">{entry.shortcut}</kbd> : <span />}
      </button>
    ),
  );

  return (
    <MenuContext.Provider value={api}>
      {children}
      {shadcn ? (
        <PointMenu menu={menu} onClose={close} />
      ) : shown ? (
        <div
          ref={panel}
          role="menu"
          aria-label={shown.menu.label}
          onKeyDown={onKeyDown}
          onContextMenu={(event) => event.preventDefault()}
          style={{
            left: shown.position?.left ?? shown.menu.x,
            top: shown.position?.top ?? shown.menu.y,
            visibility: shown.position ? "visible" : "hidden",
          }}
          className={cn(
            "motion-menu-in fixed z-[60] flex min-w-52 max-w-80 origin-top-left flex-col bg-surface text-ink shadow-float",
            glass ? "rounded-[20px] p-1.5" : "rounded-[10px] p-1.25",
          )}
        >
          {items}
        </div>
      ) : null}
    </MenuContext.Provider>
  );
}
