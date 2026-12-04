import { definePlugin } from "@/core";

export default definePlugin({
  id: "imagine",
  itemActions: [
    {
      icon: "imagine",
      id: "iterate",
      order: 10,
      run: () => import("../a/adopt"),
      title: "Iterate in Imagine",
    },
  ],
  spaces: [
    {
      component: () => import("./BranchSpace"),
      icon: "imagine",
      id: "imagine",
      order: 30,
      title: "Imagine",
    },
  ],
  title: "Imagine",
});
