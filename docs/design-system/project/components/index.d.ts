// The props of the previews in bundle.js, which draw the Classic look and also work uncontrolled (defaultValue…).
// The app's own props are in apps/desktop/src/components (ui/*.tsx, context-menu.tsx, gallery/*.tsx).
import type * as React from 'react';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: once per view. secondary: the alternative. plain: a link-like action. ghost: low weight. danger: removal. */
  variant?: 'primary' | 'secondary' | 'plain' | 'ghost' | 'danger';
  /** lg is the main action of a page that has little else on it. */
  size?: 'lg' | 'md' | 'sm';
  /** Covers the label with a spinner and disables the button; width stays the same. */
  loading?: boolean;
}
export declare function Button(props: ButtonProps): React.ReactElement;

export interface TextFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'prefix'> {
  label: string;
  /** Quiet qualifier after the label, e.g. "beta" for the picked site. */
  tag?: string;
  hint?: React.ReactNode;
  /** Replaces the hint and turns the border danger. */
  error?: string;
  /** Fixed text before the input, e.g. "@". */
  prefix?: string;
  /** Use the mono family (handles, paths, sizes like 2M). */
  mono?: boolean;
}
export declare function TextField(props: TextFieldProps): React.ReactElement;

export interface SegmentedOption { value: string; label: string; tag?: string; title?: string; disabled?: boolean }
export interface SegmentedProps {
  /** Accessible name of the group. */
  label: string;
  options: Array<SegmentedOption | string>;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  size?: 'md' | 'sm';
}
export declare function Segmented(props: SegmentedProps): React.ReactElement;

export interface SwitchProps {
  label: string;
  hint?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
}
export declare function Switch(props: SwitchProps): React.ReactElement;

export interface DisclosureProps {
  title: string;
  /** Quiet text after the title, e.g. "2 changed". */
  meta?: string;
  defaultOpen?: boolean;
  children?: React.ReactNode;
}
export declare function Disclosure(props: DisclosureProps): React.ReactElement;

export interface CommandStep { label: string; command: string }
export interface CommandBlockProps {
  /** One command… */
  command?: string;
  label?: string;
  /** …or several steps, when a download can't be made in one pass. */
  steps?: CommandStep[];
}
export declare function CommandBlock(props: CommandBlockProps): React.ReactElement;

export interface StatusProps {
  state: 'queued' | 'running' | 'stopping' | 'done' | 'failed' | 'stopped' | 'interrupted';
  /** Quiet detail after the word, e.g. "username · 02:14". */
  children?: React.ReactNode;
}
export declare function Status(props: StatusProps): React.ReactElement;

export interface LogLine { text: string; level?: 'info' | 'skip' | 'warning' | 'error' }
export interface LogViewProps {
  /** Strings are classified: "# " = skip, "[x][warning]" = warning, "[x][error]" = error. */
  lines: Array<LogLine | string>;
  maxHeight?: number | string;
  label?: string;
}
export declare function LogView(props: LogViewProps): React.ReactElement;

export interface NoticeProps {
  tone?: 'info' | 'warning' | 'danger';
  title?: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  /** Draws the close button. */
  onClose?: () => void;
}
export declare function Notice(props: NoticeProps): React.ReactElement;

export interface GroupProps {
  title?: string;
  /** Background, behind an ⓘ beside the title. */
  info?: string;
  /** A line below the box that is used, not read: a total with its button. */
  foot?: React.ReactNode;
  children?: React.ReactNode;
}
export declare function Group(props: GroupProps): React.ReactElement;

export interface RowProps { label: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }
export declare function Row(props: RowProps): React.ReactElement;

export interface SelectProps {
  /** Accessible name. */
  label: string;
  options: Array<{ value: string; label: string } | string>;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
}
export declare function Select(props: SelectProps): React.ReactElement;

export interface AlertProps { title: string; confirmLabel: string; children?: React.ReactNode; onCancel?: () => void; onConfirm?: () => void }
export declare function Alert(props: AlertProps): React.ReactElement;

export type TabId = 'library' | 'favorites' | 'download' | 'history' | 'search';
export interface TabBarProps { current?: TabId; defaultCurrent?: TabId; onChange?: (tab: TabId) => void }
export declare function TabBar(props: TabBarProps): React.ReactElement;

export interface ThumbnailProps {
  /** The file name; it is the button's accessible name. */
  name: string;
  width?: number;
  height?: number;
  kind?: 'image' | 'video';
  duration?: string;
  /** Files in the post; more than one draws the stack badge. */
  count?: number;
  favorite?: boolean;
  /** How far a partly watched video got, 0 to 1. */
  progress?: number;
  active?: boolean;
  /** Select mode: shows the check box and sets aria-pressed. */
  selectable?: boolean;
  selected?: boolean;
}
export declare function Thumbnail(props: ThumbnailProps): React.ReactElement;

export interface ToolbarAction { label: string; icon: string; shortcut?: string; pressed?: boolean; disabled?: boolean }
export interface ToolbarProps { label: string; actions: ToolbarAction[]; }
export declare function Toolbar(props: ToolbarProps): React.ReactElement;

export interface LightboxProps {
  name: string;
  position: number;
  total: number;
  actions?: ToolbarAction[];
}
export declare function Lightbox(props: LightboxProps): React.ReactElement;

export interface ThemeToggleProps {
  theme?: 'light' | 'dark';
  defaultTheme?: 'light' | 'dark';
  onChange?: (theme: 'light' | 'dark') => void;
}
export declare function ThemeToggle(props: ThemeToggleProps): React.ReactElement;

export interface ContextMenuItem { label: string; icon?: string; shortcut?: string; danger?: boolean; disabled?: boolean; onSelect?: () => void }
export interface ContextMenuProps {
  label: string;
  /** "-" draws a separator. */
  items: Array<ContextMenuItem | '-'>;
}
export declare function ContextMenu(props: ContextMenuProps): React.ReactElement;

export interface SelectionBarProps {
  count: number;
  /** The size in words, e.g. "48 MB". */
  size?: string;
  onSelectAll?: () => void;
  onClear?: () => void;
  onFavorite?: () => void;
  onAddToAlbum?: () => void;
  onDownload?: () => void;
  onDelete?: () => void;
  onDone?: () => void;
}
export declare function SelectionBar(props: SelectionBarProps): React.ReactElement;

declare global {
  interface Window {
    grabberX: {
      Button: typeof Button;
      Group: typeof Group;
      Row: typeof Row;
      TextField: typeof TextField;
      Segmented: typeof Segmented;
      Select: typeof Select;
      Switch: typeof Switch;
      Disclosure: typeof Disclosure;
      CommandBlock: typeof CommandBlock;
      Status: typeof Status;
      LogView: typeof LogView;
      Notice: typeof Notice;
      Alert: typeof Alert;
      ContextMenu: typeof ContextMenu;
      TabBar: typeof TabBar;
      ThemeToggle: typeof ThemeToggle;
      Thumbnail: typeof Thumbnail;
      SelectionBar: typeof SelectionBar;
      Toolbar: typeof Toolbar;
      Lightbox: typeof Lightbox;
    };
  }
}
