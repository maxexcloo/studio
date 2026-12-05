import { icons } from "../../ui/icons";
import {
  WorkspaceSectionSelect,
  useWorkspaceSection,
  visibleSections,
} from "../../ui/WorkspaceSections";
import { useIsAdmin, useMultiUser, usePlugin } from "../auth/AccountGate";

// Insights, personal settings and administration, each by name, with About last.
const settingSections = {
  "learnt-taste": {
    label: "Learnt From Your Ratings",
    icon: icons.like,
    group: "Insights",
  },
  "usage-statistics": {
    label: "Usage Statistics",
    icon: icons.history,
    admin: true,
    group: "Insights",
  },
  account: {
    label: "Account",
    icon: icons.account,
    group: "Personal",
  },
  appearance: {
    label: "Appearance",
    icon: icons.appearance,
    group: "Personal",
  },
  dream: {
    label: "Dream",
    icon: icons.dream,
    group: "Personal",
  },
  preferences: {
    label: "Preferences",
    icon: icons.settings,
    group: "Personal",
  },
  taste: {
    label: "Taste",
    icon: icons.taste,
    group: "Personal",
  },
  "dream-policy": {
    label: "Dream Policy",
    icon: icons.dream,
    admin: true,
    group: "Administration",
  },
  groups: {
    label: "Groups",
    icon: icons.group,
    admin: true,
    group: "Administration",
  },
  studio: {
    label: "Studio",
    icon: icons.studio,
    admin: true,
    group: "Administration",
  },
  users: {
    label: "Users",
    icon: icons.users,
    admin: true,
    group: "Administration",
  },
  "where-work-runs": {
    label: "Where Work Runs",
    icon: icons.routing,
    admin: true,
    group: "Administration",
  },
  workers: {
    label: "Workers",
    icon: icons.workers,
    admin: true,
    group: "Administration",
  },
  shortcuts: {
    label: "Keyboard Shortcuts",
    icon: icons.shortcuts,
    apart: true,
  },
  about: {
    label: "About",
    icon: icons.details,
    apart: true,
  },
};
const multiUserOnly = new Set(["groups", "users"]);
/** Sections that need a plugin Studio runs and the account's group allows. */
const pluginOf: Record<string, string> = {
  dream: "dream",
  "dream-policy": "dream",
  "learnt-taste": "taste",
  taste: "taste",
};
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
/** The open Settings section, or "" outside Settings. */
export function useSettingsSection() {
  const { options } = useSettingsNavigation();
  const { location, active } = useWorkspaceSection(options);
  return location.pathname === "/settings" ? active : "";
}
export function SettingsTitle() {
  const { options } = useSettingsNavigation();
  return <WorkspaceSectionSelect label="Settings" sections={options} />;
}
