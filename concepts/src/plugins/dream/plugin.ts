import { definePlugin } from "@/core";

// Placement is a concept question: a space right of Gallery (here), an auto mode in Imagine,
// or a "For You" feed inside Gallery.
export default definePlugin({
  description: "Automatic work from your taste",
  id: "dream",
  spaces: [
    {
      component: () => import("./DreamSpace"),
      icon: "dream",
      id: "dream",
      order: 50,
      title: "Dream",
    },
  ],
  title: "Dream",
});
