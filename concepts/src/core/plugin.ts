// The web plugin contract. A plugin's manifest is small and eager; everything it contributes
// is lazily imported, so code loads only when a space, action, tool or section is used.
import type { ComponentType } from "react";

import type { IconName } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

type Lazy<T> = () => Promise<{ default: T }>;

/** What the host lets a plugin's actions do. */
export type Host = {
  /** Moves the pager to a space by id. */
  go: (spaceId: string) => void;
  prompt: string;
  setPrompt: (prompt: string) => void;
};

type Contribution = {
  icon?: IconName;
  id: string;
  /** Position among all plugins' contributions of the same kind, ascending. */
  order: number;
  title: string;
};

/** A top-level space in the Pager. */
export type SpaceContribution = Contribution & { component: Lazy<ComponentType> };

/** An action on a media item, shown in item menus. */
export type ItemActionContribution = Contribution & {
  destructive?: boolean;
  run: Lazy<(item: MediaItem, host: Host) => void>;
};

/** A section in Settings. */
export type SettingsContribution = Contribution & { component: Lazy<ComponentType> };

/** A tool in the composer's tool menu. */
export type ComposerToolContribution = Contribution & { run: Lazy<(host: Host) => void> };

export type StudioPlugin = {
  composerTools?: ComposerToolContribution[];
  id: string;
  itemActions?: ItemActionContribution[];
  settings?: SettingsContribution[];
  spaces?: SpaceContribution[];
  title: string;
};

export function definePlugin(plugin: StudioPlugin) {
  return plugin;
}
