import { ListVideo, MessageSquare, WandSparkles } from "lucide";

import type { PluginUI } from "../../data/plugins/define";

/** What each web plugin adds to the shell, without its code: `features/<id>/plugin.ts` holds its screen. */
export const PLUGINS = {
  chat: { id: "chat", tab: { icon: MessageSquare, label: "Chat" }, shortcuts: "Chat" },
  compare: { id: "compare", paths: ["/compare/"], shortcuts: "Compare" },
  dream: { id: "dream", tab: { icon: WandSparkles, label: "Dream" } },
  storyboard: {
    id: "storyboard",
    tab: { icon: ListVideo, label: "Storyboards" },
    paths: ["/storyboard"],
  },
} satisfies Record<string, PluginUI>;
export const pluginList: PluginUI[] = Object.values(PLUGINS);
