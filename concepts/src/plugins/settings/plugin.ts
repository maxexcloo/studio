import { definePlugin } from "@/core";
import { recordSection } from "@/plugins/library/plugin";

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
      icon: "settings",
      id: "appearance",
      order: 5,
      title: "Appearance",
    },
    {
      component: () =>
        import("./Personal").then(({ Notifications }) => ({ default: Notifications })),
      group: "personal",
      icon: "warning",
      id: "notifications",
      order: 10,
      title: "Notifications",
    },
    {
      component: () => import("./Personal").then(({ Taste }) => ({ default: Taste })),
      group: "personal",
      icon: "like",
      id: "taste",
      order: 15,
      title: "Taste",
    },
    {
      component: () => import("./Personal").then(({ Shortcuts }) => ({ default: Shortcuts })),
      group: "personal",
      icon: "list",
      id: "shortcuts",
      order: 40,
      title: "Keyboard Shortcuts",
    },
    {
      ...recordSection(
        "accounts",
        { delete: "Remove Account", noun: "Account", plural: "Accounts" },
        50,
        "person",
      ),
      group: "administration",
    },
    {
      ...recordSection(
        "groups",
        { delete: "Delete Group", noun: "Group", plural: "Groups" },
        55,
        "list",
      ),
      group: "administration",
    },
    {
      ...recordSection(
        "limits",
        { delete: "Remove Limit", noun: "Limit", plural: "Usage Limits" },
        60,
        "warning",
      ),
      group: "administration",
    },
    {
      component: () => import("./Admin").then(({ Plugins }) => ({ default: Plugins })),
      group: "administration",
      icon: "settings",
      id: "plugins",
      order: 65,
      title: "Plugins",
    },
    {
      component: () => import("./Admin").then(({ Deployment }) => ({ default: Deployment })),
      group: "administration",
      icon: "info",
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
