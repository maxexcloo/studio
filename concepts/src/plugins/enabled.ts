// Enabled plugins. Only plugins imported here enter the bundle.
import chat from "./chat/plugin";
import dream from "./dream/plugin";
import gallery from "./gallery/plugin";
import imagine from "./imagine/plugin";
import library from "./library/plugin";
import settings from "./settings/plugin";

export const plugins = [chat, imagine, gallery, dream, library, settings];
