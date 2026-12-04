import { definePlugin } from "@/core";
import { ACTIONS } from "@/kit";

export default definePlugin({
  description: "The composer for images and videos",
  id: "imagine",
  itemActions: [
    {
      icon: ACTIONS.iterate.icon,
      id: "iterate",
      order: 10,
      run: () => import("./adopt"),
      title: ACTIONS.iterate.label,
    },
  ],
  spaces: [
    {
      component: () => import("./ImagineSpace"),
      icon: "imagine",
      id: "imagine",
      order: 30,
      title: "Imagine",
    },
  ],
  title: "Imagine",
});
