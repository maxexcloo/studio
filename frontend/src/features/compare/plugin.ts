import { lazy } from "solid-js";

import type { PluginUI } from "../../data/plugins/define";

export default {
  id: "compare",
  screen: lazy(() => import("./compare")),
  paths: ["/compare/"],
  shortcuts: "Compare",
} satisfies PluginUI;
