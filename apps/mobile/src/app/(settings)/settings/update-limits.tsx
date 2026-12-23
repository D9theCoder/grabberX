import UpdateLimitsScreen from "../../(tabs)/(library)/update-limits";
import { useHideTabs } from "../../../ui/tab-space";

export default function SettingsUpdateLimitsScreen() {
  useHideTabs(true);
  return <UpdateLimitsScreen />;
}
