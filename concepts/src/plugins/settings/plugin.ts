import { definePlugin } from "@/core";
import { recordSection } from "@/plugins/library/plugin";

/** What each section holds, so search finds a setting by its options as well as its title. */
export const SEARCH_TERMS: Record<string, string> = {
  about: "version licence credits diagnostics",
  account: "profile name email password sign out token mcp",
  accounts: "users people invite members",
  appearance: "theme dark light system mode colour gallery layout compact comfortable",
  groups: "teams members",
  limits: "quota usage cap",
  notifications: "push alerts badge finished work dream results",
  plugins: "extensions mcp cloud civitai reddit",
  shortcuts: "keys hotkeys",
  studio: "deployment radiance hostname server data",
  taste: "ratings reflection usage statistics reset",
};

export default definePlugin({
  description: "Accounts, groups, share links",
  id: "settings",
  settings: [
    {
      component: () => import("./Personal").then(({ Account }) => ({ default: Account })),
      group: "personal",
      icon: "person",
      id: "account",
      order: 0,
      title: "Account",
    },
    {
      component: () => import("./Personal").then(({ Appearance }) => ({ default: Appearance })),
      group: "personal",
      icon: "contrast",
      id: "appearance",
      order: 5,
      title: "Appearance",
    },
    {
      component: () =>
        import("./Personal").then(({ Notifications }) => ({ default: Notifications })),
      group: "personal",
      icon: "bell",
      id: "notifications",
      order: 10,
      title: "Notifications",
    },
    {
      component: () => import("./Personal").then(({ Taste }) => ({ default: Taste })),
      group: "personal",
      icon: "palette",
      id: "taste",
      order: 15,
      title: "Taste",
    },
    {
      component: () => import("./Personal").then(({ Shortcuts }) => ({ default: Shortcuts })),
      group: "personal",
      icon: "keyboard",
      id: "shortcuts",
      order: 40,
      title: "Keyboard Shortcuts",
    },
    {
      ...recordSection(
        "accounts",
        { delete: "Remove Account", noun: "Account", plural: "Accounts" },
        50,
        "people",
      ),
      group: "administration",
    },
    {
      ...recordSection(
        "groups",
        { delete: "Delete Group", noun: "Group", plural: "Groups" },
        55,
        "folder",
      ),
      group: "administration",
    },
    {
      ...recordSection(
        "limits",
        { delete: "Remove Limit", noun: "Limit", plural: "Usage Limits" },
        60,
        "gauge",
      ),
      group: "administration",
    },
    {
      component: () => import("./Admin").then(({ Plugins }) => ({ default: Plugins })),
      group: "administration",
      icon: "plug",
      id: "plugins",
      order: 65,
      title: "Plugins",
    },
    {
      component: () => import("./Admin").then(({ Deployment }) => ({ default: Deployment })),
      group: "administration",
      icon: "server",
      id: "studio",
      order: 75,
      title: "Studio",
    },
    {
      component: () => import("./Admin").then(({ About }) => ({ default: About })),
      group: "about",
      icon: "info",
      id: "about",
      order: 80,
      title: "About",
    },
  ],
  title: "Settings",
});
