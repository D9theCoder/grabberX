/** Settings → Storage: what grabberX takes on this phone and on the PC, the limits, and how to clear each thing by itself. */
import { useState } from "react";
import type { PcSettingsForm } from "./pc-settings";
import { PcStorageSettings } from "./storage-pc";
import { PhoneStorageSettings } from "./storage-phone";
import { Segmented } from "../ui/group";
import type { useMessage } from "../ui/bars";

const PLACES = [
  { value: "phone", label: "This phone" },
  { value: "pc", label: "PC" },
] as const;
type Place = (typeof PLACES)[number]["value"];

let lastPlace: Place = "phone";

export interface StorageProps {
  form: PcSettingsForm;
  /** This tab is in front: only then are the sizes read. */
  shown: boolean;
  say: ReturnType<typeof useMessage>["say"];
}

export function StorageSettings(props: StorageProps) {
  const [chosen, setPlace] = useState<Place>(lastPlace);
  // The PC's side needs the PC, so without it there is nothing to choose between.
  const { away } = props.form;
  const place = away ? "phone" : chosen;
  return (
    <>
      {away ? null : (
        <Segmented
          label="Storage on"
          value={place}
          options={PLACES}
          onChange={(next) => {
            lastPlace = next;
            setPlace(next);
          }}
          stretch
        />
      )}
      {place === "phone" ? <PhoneStorageSettings {...props} /> : <PcStorageSettings {...props} />}
    </>
  );
}
