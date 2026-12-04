import { definePlugin } from "@/core";

export default definePlugin({
  id: "settings",
  settings: [
    { component: () => import("./GeneralSettings"), id: "general", order: 0, title: "General" },
  ],
  title: "Settings",
});
