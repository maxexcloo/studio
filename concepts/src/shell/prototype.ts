import { definePlugin } from "@/core";

/** The concept shell plugs its own links into Settings through the same contract. */
export default definePlugin({
  id: "prototype",
  settings: [
    {
      component: () => import("./PrototypeSettings"),
      group: "about",
      icon: "sparkle",
      id: "prototype",
      order: 100,
      title: "Prototype",
    },
  ],
  title: "Prototype",
});
