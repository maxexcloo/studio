import { Pages } from "./Pages";
import { useSettingsPages } from "./settingsPages";

export default function SettingsScreen() {
  return <Pages pages={useSettingsPages()} title="Settings" />;
}
