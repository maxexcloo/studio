import { useQuery } from "@tanstack/react-query";

import { queries } from "./cache/queries.ts";

/** What the account's features and enabled plugins let the composer offer. */
export function useAccess() {
  const me = useQuery(queries.me()).data;
  const features = me?.access.features ?? {};
  const plugins = me?.enabledPlugins ?? [];
  return {
    admin: me?.role === "administrator",
    assistant: Boolean(features.promptAssistant && plugins.includes("chat")),
    characters: Boolean(features.characters && plugins.includes("library")),
    cloud: Boolean(features.cloudModels && plugins.includes("cloud")),
    compare: plugins.includes("compare"),
    library: plugins.includes("library"),
    loras: Boolean(features.loras && plugins.includes("library")),
    /** The gallery finds similar items with its embedding model. */
    similar: Boolean(me?.similar),
    /** Taste writes prompt ideas from the account's stars and hides. */
    taste: Boolean(features.promptAssistant && plugins.includes("taste")),
    uncensored: Boolean(features.uncensoredModels),
  };
}
