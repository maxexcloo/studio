import { definePlugin } from "@/core";

export default definePlugin({
  id: "library",
  settings: [
    { component: () => import("./LibrarySettings"), id: "library", order: 10, title: "Library" },
  ],
  title: "Library",
});
