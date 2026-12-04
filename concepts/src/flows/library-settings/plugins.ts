// The plugins every Library & Settings concept manages. Civitai and Reddit add browsing sources
// and Dream its settings here, so turning a plugin off in Settings › Plugins removes them too.
import {
  definePlugin,
  type LibraryContribution,
  type SettingsContribution,
  type StudioPlugin,
} from "@/core";
import chat from "@/plugins/chat/plugin";
import civitaiPlugin from "@/plugins/civitai/plugin";
import dreamPlugin from "@/plugins/dream/plugin";
import gallery from "@/plugins/gallery/plugin";
import library from "@/plugins/library/plugin";
import settings, { SEARCH_TERMS as SETTINGS_TERMS } from "@/plugins/settings/plugin";

const browse = (id: "civitai" | "reddit", title: string, order: number) => ({
  component: () =>
    import("@/plugins/library/Browse").then(({ browseSource }) => ({ default: browseSource(id) })),
  icon: "search" as const,
  id,
  order,
  title,
});

const civitai = definePlugin({ ...civitaiPlugin, library: [browse("civitai", "Civitai", 100)] });
const reddit = definePlugin({
  description: "Browse subreddits and recreate posts",
  id: "reddit",
  library: [browse("reddit", "Reddit", 110)],
  title: "Reddit",
});

/** Browsing sources, which open as media grids rather than forms. */
export const SOURCES = new Set<LibraryContribution>(
  [civitai, reddit].flatMap((plugin) => plugin.library ?? []),
);

export const dream = definePlugin({
  ...dreamPlugin,
  settings: [
    {
      component: () =>
        import("@/plugins/settings/Personal").then(({ Dream }) => ({ default: Dream })),
      group: "personal",
      icon: "dream",
      id: "dream",
      order: 18,
      title: "Dream",
    },
    {
      component: () =>
        import("@/plugins/settings/Admin").then(({ DreamPolicy }) => ({ default: DreamPolicy })),
      group: "administration",
      icon: "dream",
      id: "dream-policy",
      order: 70,
      title: "Dream Policy",
    },
  ],
});

/** Search terms for every managed section that has options beyond its title. */
export const SEARCH_TERMS: Record<string, string> = {
  ...SETTINGS_TERMS,
  dream: "taste video overnight",
  "dream-policy": "nightly limit share group",
};

const optional = [
  civitai,
  reddit,
  definePlugin({ description: "Tools for agents, with personal tokens", id: "mcp", title: "MCP" }),
  definePlugin({ description: "Grok and other cloud providers", id: "cloud", title: "Cloud" }),
];

/** Sections that draw their own pages; other plugins' sections get a page around them. */
export const FRAMED = new Set<LibraryContribution | SettingsContribution>(
  [library, settings, dream, ...optional].flatMap((plugin) => [
    ...(plugin.library ?? []),
    ...(plugin.settings ?? []),
  ]),
);

/**
 * Library, the optional plugins and Settings carrying the concept's own spaces, so they stay
 * on with Settings. `standalone` concepts stand in for the pager and keep no other spaces.
 */
export function managed(spaces: StudioPlugin["spaces"], { standalone = false } = {}) {
  const others = standalone
    ? [chat, gallery, dream].map(({ spaces: _spaces, ...plugin }) => plugin)
    : [];
  return [...others, library, ...optional, definePlugin({ ...settings, spaces })];
}
