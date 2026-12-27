import { lazy } from "solid-js";

import type { PluginUI } from "../../data/plugins/define";

export default {
  id: "storyboard",
  screen: lazy(() => import("./storyboard")),
  paths: ["/storyboard"],
} satisfies PluginUI;
