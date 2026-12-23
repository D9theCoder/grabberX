import { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { OfflineIndexAccount, OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { websitesOf } from "../core/singles";
import { TextButton } from "../ui/controls";
import { SelectPill } from "../ui/group";
import { useLook } from "../ui/look";
import { FilterChip } from "../ui/material";
import { GlobeIcon } from "../ui/menu-icons";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { space, useColors } from "../ui/theme";

/** Which website's files Singles shows. `website` is empty for all of them. */
export function useWebsite(account: OfflineIndexAccount | null | undefined, files: readonly OfflineIndexFile[] | undefined) {
  const [chosen, setWebsite] = useState("");
  const known = account?.websites;
  const websites = useMemo(() => websitesOf(known, files ?? []), [known, files]);
  // Its last file may have been deleted while it was chosen.
  return { websites, website: websites.includes(chosen) ? chosen : "", setWebsite };
}

/** Under a grid's tools, drawn in each look as the Library list draws its Site filter. */
export function WebsiteFilter({ websites, website, onChange }: { websites: readonly string[]; website: string; onChange: (website: string) => void }) {
  const { glass, material } = useLook();
  const { accent } = useColors();
  const [open, setOpen] = useState(false);
  if (websites.length < 2) return null;
  const close = () => setOpen(false);
  const pick = afterClosing(close);
  const label = website || "All websites";
  const button = { accessibilityLabel: `Website: ${label}`, onPress: () => setOpen(true) };
  return (
    <>
      {material ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipLine} contentContainerStyle={styles.chips}>
          <FilterChip {...button} label={website || "Website"} on={website !== ""} />
        </ScrollView>
      ) : (
        <View style={[styles.line, styles.row, glass ? styles.pill : styles.tool]}>
          {glass ? <SelectPill {...button} value={label} /> : <TextButton {...button} menu label={label} icon={<GlobeIcon color={accent} size={22} />} style={styles.shrinks} />}
        </View>
      )}
      <Menu open={open} onClose={close}>
        <SheetHeading>Website</SheetHeading>
        <SheetRow label="All websites" checked={website === ""} onPress={pick(() => onChange(""))} />
        {websites.map((site) => (
          <SheetRow key={site} label={site} checked={website === site} onPress={pick(() => onChange(site))} />
        ))}
      </Menu>
    </>
  );
}

const styles = StyleSheet.create({
  line: { marginTop: -space.small, marginBottom: space.small },
  chipLine: { marginTop: -space.medium, marginBottom: space.small },
  row: { flexDirection: "row" },
  pill: { paddingHorizontal: space.screen },
  // The button's own padding brings its icon in line with the title.
  tool: { paddingHorizontal: space.tight },
  chips: { paddingHorizontal: space.screen, paddingVertical: space.small },
  shrinks: { flexShrink: 1 },
});
