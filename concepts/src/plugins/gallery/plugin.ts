import { definePlugin } from "@/core";

export default definePlugin({
  description: "Everything you made, with downloads",
  id: "gallery",
  itemActions: [
    {
      icon: "download",
      id: "download",
      order: 20,
      run: () => import("./download"),
      title: "Download",
    },
  ],
  settings: [
    {
      component: () => import("./GallerySettings"),
      group: "personal",
      icon: "gallery",
      id: "gallery",
      order: 30,
      title: "Gallery",
    },
  ],
  spaces: [
    {
      component: () => import("./GallerySpace"),
      icon: "gallery",
      id: "gallery",
      order: 40,
      title: "Gallery",
    },
  ],
  title: "Gallery",
});
