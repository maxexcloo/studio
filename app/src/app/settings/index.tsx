import { Pages } from "@/components/Pages";
import { useSettingsPages } from "@/components/pages";

export default function Settings() {
  return <Pages pages={useSettingsPages()} title="Settings" />;
}
