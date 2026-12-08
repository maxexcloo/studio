import { icons } from "../../ui/icons";

// Personal settings and administration, each by name, with About last.
export const settingSections = {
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
  configuration: {
    label: "Configuration",
    icon: icons.configuration,
    admin: true,
    group: "Administration",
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
export const multiUserOnly = new Set(["groups", "users"]);
/** Sections that need a plugin Studio runs and the account's group allows. */
export const pluginOf: Record<string, string> = {
  "dream-policy": "dream",
  taste: "taste",
};
