import { lazy } from "solid-js";

import type { PluginScreen } from "../../data/plugins/define";

export default {
  screen: lazy(() => import("./storyboard")),
} satisfies PluginScreen;
