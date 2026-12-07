import { visibleSections } from "../../ui/WorkspaceSections";
import { useIsAdmin, useMultiUser, usePlugin } from "../auth/AccountGate";
import { multiUserOnly, pluginOf, settingSections } from "./settingSections";

export function useSettingsNavigation() {
  const multi = useMultiUser();
  const admin = useIsAdmin();
  const plugins: Record<string, boolean> = { dream: usePlugin("dream"), taste: usePlugin("taste") };
  return {
    admin,
    options: visibleSections(
      settingSections,
      admin,
      (key) => (multi || !multiUserOnly.has(key)) && (!pluginOf[key] || plugins[pluginOf[key]!]),
    ).map((section) => (section.value === "account" ? { ...section, initial: true } : section)),
  };
}
