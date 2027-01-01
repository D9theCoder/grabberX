import { router } from "expo-router";
import { WordChip } from "../ui/word-chip";

/** Beside the Library's title: only what this phone holds, or everything. Offline is a page of its own underneath. */
export function OfflineTag({ on }: { on: boolean }) {
  return (
    <WordChip
      role="button"
      label="Offline"
      accessibilityLabel={on ? "Offline, on. Shows only what is on this phone" : "Offline, off. Show only what is on this phone"}
      on={on}
      onPress={() => router.navigate(on ? "/" : "/offline")}
    />
  );
}
