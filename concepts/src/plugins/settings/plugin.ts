import { definePlugin } from "@/core";

export default definePlugin({
  id: "settings",
  settings: [
    {
      component: () => import("./GeneralSettings"),
      group: "personal",
      icon: "person",
      id: "general",
      order: 0,
      title: "General",
    },
    {
      component: () => import("./PluginsSettings"),
      group: "administration",
      icon: "settings",
      id: "plugins",
      order: 10,
      title: "Plugins",
    },
    {
      component: () => import("./AboutSettings"),
      group: "about",
      icon: "info",
      id: "about",
      order: 0,
      title: "About",
    },
  ],
  title: "Settings",
});
