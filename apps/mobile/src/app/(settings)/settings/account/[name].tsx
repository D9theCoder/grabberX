import AccountScreen from "../../../(tabs)/(library)/account/[name]";
import { useHideTabs } from "../../../../ui/tab-space";

/** An album opened from Settings lies on it, and so does its way back. The tabs under it can't be seen from here. */
export default function SettingsAccountScreen() {
  useHideTabs(true);
  return <AccountScreen />;
}
