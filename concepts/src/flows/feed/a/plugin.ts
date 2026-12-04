import { definePlugin } from "@/core";
import { ACTIONS } from "@/kit";

export default definePlugin({
  id: "imagine",
  itemActions: [
    {
      icon: ACTIONS.iterate.icon,
      id: "iterate",
      order: 10,
      run: () => import("@/plugins/imagine/adopt"),
      title: ACTIONS.iterate.label,
    },
  ],
  spaces: [
    {
      component: () => import("./StreamSpace"),
      icon: "imagine",
      id: "imagine",
      order: 30,
      title: "Imagine",
    },
  ],
  title: "Imagine",
});
