import type { PluginUI } from "../../data/plugins/define";
import chat from "../chat/plugin";
import compare from "../compare/plugin";
import dream from "../dream/plugin";
import storyboard from "../storyboard/plugin";

/** The plugins that add to the shell, each declared in its own folder's `plugin.ts`. */
export const PLUGINS = { chat, compare, dream, storyboard };
export const pluginList: PluginUI[] = Object.values(PLUGINS);
