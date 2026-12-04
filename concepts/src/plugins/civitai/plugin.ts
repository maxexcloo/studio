import { definePlugin } from "@/core";

// Not in enabled.ts, so none of this reaches the bundle; enabling it is one import.
export default definePlugin({
  description: "Models, images and videos, imported into Library",
  id: "civitai",
  itemActions: [
    {
      id: "civitai-similar",
      order: 40,
      run: () => import("./similar"),
      title: "Find Similar on Civitai",
    },
  ],
  title: "Civitai",
});
