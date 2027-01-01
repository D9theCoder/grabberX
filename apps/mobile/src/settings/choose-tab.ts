import { createContext } from "react";
import { openScreen } from "../ui/go";

const TAB_IDS = ["general", "downloads", "motion", "phone", "storage", "drive"] as const;
/** The sections at the bottom of Settings. */
export type TabId = (typeof TAB_IDS)[number];
export const isTab = (value: unknown): value is TabId => TAB_IDS.includes(value as TabId);

/** Goes to another section: a switch of tabs where they are, else Settings opens on it. */
export const ChooseTab = createContext<(tab: TabId) => void>((tab) => openScreen(`/settings/${tab}`));
