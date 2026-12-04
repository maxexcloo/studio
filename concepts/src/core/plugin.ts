// The web plugin contract. A plugin's manifest is small and eager; everything it contributes
// is lazily imported, so code loads only when a space, action, tool or section is used.
import type { ComponentType } from "react";

import type { IconName } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

type Lazy<T> = () => Promise<{ default: T }>;

/** What the host lets plugins do. */
export type Host = {
  /** Focuses the composer in the current space, if it has one. */
  focusComposer: () => void;
  /** Moves the pager to a space by id. */
  go: (spaceId: string) => void;
  /** Every plugin this host was given, with whether it is on. */
  plugins: { description?: string; enabled: boolean; id: string; title: string }[];
  /** The current space's composer draft. Each space keeps its own. */
  prompt: string;
  /** Turns a plugin on or off; its contributions appear or disappear at once. */
  setPluginEnabled: (id: string, enabled: boolean) => void;
  /** Sets a space's draft: the current space unless one is named, e.g. before `go`. */
  setPrompt: (prompt: string, spaceId?: string) => void;
};

type Contribution = {
  icon?: IconName;
  id: string;
  /** Position among all plugins' contributions of the same kind, ascending. */
  order: number;
  title: string;
};

/** A lazily loaded screen: a space, a Library section or a Settings section. */
export type Section = Contribution & { component: Lazy<ComponentType> };

/** A top-level space in the Pager. */
export type SpaceContribution = Section;

/** A Library section: models, styles, LoRAs, guides. */
export type LibraryContribution = Section;

export type SettingsGroup = "about" | "administration" | "personal";

/** Settings groups in display order. */
export const SETTINGS_GROUPS: { id: SettingsGroup; title: string }[] = [
  { id: "personal", title: "Personal" },
  { id: "administration", title: "Administration" },
  { id: "about", title: "About" },
];

/** A Settings section, listed under its group. */
export type SettingsContribution = Section & { group: SettingsGroup };

/** An action on a media item, shown in item menus. */
export type ItemActionContribution = Contribution & {
  destructive?: boolean;
  run: Lazy<(item: MediaItem, host: Host) => void>;
};

/** A tool in the composer's tool menu. */
export type ComposerToolContribution = Contribution & { run: Lazy<(host: Host) => void> };

export type StudioPlugin = {
  composerTools?: ComposerToolContribution[];
  /** One line for the Plugins page, e.g. what the plugin connects to. */
  description?: string;
  id: string;
  itemActions?: ItemActionContribution[];
  library?: LibraryContribution[];
  settings?: SettingsContribution[];
  spaces?: SpaceContribution[];
  title: string;
};

export function definePlugin(plugin: StudioPlugin) {
  return plugin;
}
