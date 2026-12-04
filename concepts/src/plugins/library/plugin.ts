import { definePlugin } from "@/core";

export default definePlugin({
  id: "library",
  library: [
    {
      component: () => import("./ModelsSection"),
      icon: "imagine",
      id: "models",
      order: 10,
      title: "Models",
    },
  ],
  title: "Library",
});
