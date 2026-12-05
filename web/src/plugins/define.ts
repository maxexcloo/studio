// The web plugin contract. A manifest is plain data plus lazy loaders, so a plugin's code loads
// only when the UI uses one of its contributions; the UI library renders the descriptors.
import type { QueryClient } from "@tanstack/react-query";
import type { ComponentType } from "react";

import type { StoreMedia, StudioEventMap, StudioEventName } from "../api/types.gen.ts";

type Lazy<T> = () => Promise<{ default: T }>;

/** What the app shell lets plugin code do. */
export type Host = {
  navigate: (path: string) => void;
  queryClient: QueryClient;
  setPrompt: (prompt: string) => void;
};

type Contribution = {
  /** A name from the UI library's icon set. */
  icon?: string;
  id: string;
  /** Position among every plugin's contributions of the same kind, ascending. */
  order: number;
  title: string;
};

export type Space = Contribution & { component: Lazy<ComponentType> };

export type SettingsSection = Contribution & {
  component: Lazy<ComponentType>;
  group: "about" | "administration" | "personal";
};

export type ItemAction = Contribution & {
  destructive?: boolean;
  run: Lazy<(item: StoreMedia, host: Host) => Promise<void> | void>;
  /** Whether the action applies to an item; omitted means always. */
  when?: (item: StoreMedia) => boolean;
};

export type ComposerTool = Contribution & { run: Lazy<(host: Host) => Promise<void> | void> };

/** Cache handlers for the plugin's own events, named `<plugin id>.<event>`. */
export type EventHandlers = {
  [K in StudioEventName]?: (payload: StudioEventMap[K], client: QueryClient) => void;
};

export type StudioPlugin = {
  composerTools?: ComposerTool[];
  events?: EventHandlers;
  id: string;
  itemActions?: ItemAction[];
  settings?: SettingsSection[];
  spaces?: Space[];
  title: string;
};

export function definePlugin(plugin: StudioPlugin) {
  return plugin;
}
