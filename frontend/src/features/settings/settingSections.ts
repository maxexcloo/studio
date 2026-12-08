import { icons } from "../../ui/icons";

// What a person sets for themselves, then how Studio runs for everyone, each A–Z, with Keyboard
// Shortcuts and About last.
export const settingSections = {
  account: {
    label: "Account",
    icon: icons.account,
    group: "You",
  },
  appearance: {
    label: "Appearance",
    icon: icons.appearance,
    group: "You",
  },
  notifications: {
    label: "Notifications",
    icon: icons.notifications,
    group: "You",
  },
  taste: {
    label: "Taste",
    icon: icons.taste,
    group: "You",
  },
  configuration: {
    label: "Configuration",
    icon: icons.configuration,
    admin: true,
    group: "Studio",
  },
  defaults: {
    label: "Defaults",
    icon: icons.routing,
    admin: true,
    group: "Studio",
  },
  "dream-policy": {
    label: "Dream Policy",
    icon: icons.dream,
    admin: true,
    group: "Studio",
  },
  groups: {
    label: "Groups",
    icon: icons.group,
    admin: true,
    group: "Studio",
  },
  usage: {
    label: "Usage",
    icon: icons.usage,
    admin: true,
    group: "Studio",
  },
  users: {
    label: "Users",
    icon: icons.users,
    admin: true,
    group: "Studio",
  },
  workers: {
    label: "Workers",
    icon: icons.workers,
    admin: true,
    group: "Studio",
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
