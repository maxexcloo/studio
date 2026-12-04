import { definePlugin } from "@/core";

export default definePlugin({
  description: "The composer for images and videos",
  id: "imagine",
  itemActions: [
    {
      icon: "imagine",
      id: "iterate",
      order: 10,
      run: () => import("./iterate"),
      title: "Iterate in Imagine",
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
