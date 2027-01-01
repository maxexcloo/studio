import type { IconNode } from "lucide";
import {
  Activity,
  ArchiveRestore,
  Bell,
  Box,
  Cable,
  ChartColumn,
  ChartLine,
  Contact,
  Cpu,
  FolderKanban,
  Gauge,
  HardDrive,
  Info,
  Keyboard,
  Layers,
  LayoutTemplate,
  Lightbulb,
  MessageSquare,
  Palette,
  Plug,
  Puzzle,
  ScanSearch,
  Server,
  Settings as SettingsIcon,
  Sparkles,
  User,
  UsersRound,
  WandSparkles,
  Wrench,
} from "lucide";
import { type Component, lazy } from "solid-js";

import { keys } from "../../data/cache/queries";
import { settingsKeys } from "../../data/cache/settings";

export type Section = {
  id: string;
  title: string;
  /** The heading it sits under; none in a list without groups. */
  group: "" | "Administration" | "Library" | "Monitoring";
  /** After a divider, apart from the list above. */
  apart?: boolean;
  icon: IconNode;
  /** Studio-agent's files, listed only where the deployment runs it. */
  agent?: boolean;
  /** Hidden from a group without this feature. */
  feature?: string;
  /** Hidden when Studio has the one user. */
  accounts?: boolean;
  /** Shown while any of these plugins runs. */
  plugins?: string[];
  /** Hidden on touch screens, which have no keyboard to use it with. */
  keyboard?: boolean;
  /** What it shows that events don't keep current: read again each time it shows and the window comes back. */
  reads?: readonly (readonly string[])[];
  view: Component;
};

const of = <M>(load: () => Promise<M>, pick: (m: M) => Component) =>
  lazy(() => load().then((m) => ({ default: pick(m) })));

/** Settings: an account's own, A–Z, then Keyboard Shortcuts and Stats. */
export const SETTINGS: Section[] = [
  {
    id: "account",
    title: "Account",
    group: "",
    icon: User,
    view: lazy(() => import("./account/account")),
  },
  {
    id: "appearance",
    title: "Appearance",
    group: "",
    icon: Palette,
    view: lazy(() => import("./account/appearance")),
  },
  {
    id: "characters",
    title: "Characters",
    group: "",
    icon: Contact,
    view: of(
      () => import("../characters/characters"),
      (m) => m.Characters,
    ),
  },
  {
    id: "chat",
    title: "Chat",
    group: "",
    icon: MessageSquare,
    plugins: ["chat"],
    view: lazy(() => import("../chat/settings/chat")),
  },
  {
    id: "connections",
    title: "Connections",
    group: "",
    icon: Cable,
    plugins: ["civitai"],
    view: lazy(() => import("../civitai/settings")),
  },
  {
    id: "mcp",
    title: "MCP",
    group: "",
    icon: Plug,
    plugins: ["mcp"],
    view: lazy(() => import("../mcp/settings")),
  },
  {
    id: "models",
    title: "Models",
    group: "",
    icon: Box,
    view: lazy(() => import("./models/models")),
  },
  {
    id: "notifications",
    title: "Notifications",
    group: "",
    icon: Bell,
    view: lazy(() => import("../push/settings")),
    plugins: ["push"],
  },
  {
    id: "shortcuts",
    title: "Keyboard Shortcuts",
    group: "",
    apart: true,
    icon: Keyboard,
    keyboard: true,
    view: lazy(() => import("./shortcuts/shortcuts")),
  },
  {
    id: "stats",
    title: "Stats",
    group: "",
    apart: true,
    icon: ChartLine,
    view: lazy(() => import("./account/stats")),
  },
];

/** Administration: Studio's own, for administrators only: its groups A–Z and each group's pages A–Z, then About. */
export const ADMINISTRATION: Section[] = [
  {
    id: "chat",
    title: "Chat",
    group: "Administration",
    icon: MessageSquare,
    accounts: true,
    plugins: ["chat"],
    view: of(
      () => import("../chat/settings/chat-presets"),
      (m) => m.EveryonesPresets,
    ),
  },
  {
    id: "connections",
    title: "Connections",
    group: "Administration",
    icon: Cable,
    view: lazy(() => import("./studio/connections")),
  },
  {
    id: "dream",
    title: "Dream",
    group: "Administration",
    icon: WandSparkles,
    plugins: ["dream"],
    view: lazy(() => import("../dream/settings/studio-dream")),
  },
  {
    id: "generation",
    title: "Generation",
    group: "Administration",
    icon: Box,
    view: lazy(() => import("./models/generation")),
  },
  {
    id: "groups",
    title: "Groups",
    group: "Administration",
    icon: UsersRound,
    accounts: true,
    view: lazy(() => import("./people/groups")),
  },
  {
    id: "plugins",
    title: "Plugins",
    group: "Administration",
    icon: Puzzle,
    view: lazy(() => import("./studio/plugins")),
  },
  {
    id: "upkeep",
    title: "Upkeep",
    group: "Administration",
    icon: Wrench,
    view: lazy(() => import("./studio/upkeep")),
  },
  {
    id: "users",
    title: "Users",
    group: "Administration",
    icon: User,
    accounts: true,
    view: lazy(() => import("./people/users")),
  },
  {
    id: "files",
    title: "Files",
    group: "Library",
    icon: HardDrive,
    agent: true,
    view: of(
      () => import("../library/files/files"),
      (m) => m.Files,
    ),
  },
  {
    id: "loras",
    title: "LoRAs",
    group: "Library",
    icon: Layers,
    feature: "loras",
    view: of(
      () => import("../library/loras/loras"),
      (m) => m.Loras,
    ),
  },
  {
    id: "models",
    title: "Models",
    group: "Library",
    icon: Cpu,
    view: of(
      () => import("./models/library-models"),
      (m) => m.LibraryModels,
    ),
  },
  {
    id: "templates",
    title: "Templates",
    group: "Library",
    icon: LayoutTemplate,
    view: of(
      () => import("../library/templates/templates"),
      (m) => m.Templates,
    ),
  },
  {
    id: "performance",
    title: "Performance",
    group: "Monitoring",
    icon: Gauge,
    view: lazy(() => import("./monitoring/performance")),
  },
  {
    id: "quality",
    title: "Quality",
    group: "Monitoring",
    icon: ScanSearch,
    plugins: ["dream"],
    view: of(
      () => import("../dream/quality"),
      (m) => m.Quality,
    ),
  },
  {
    id: "radiance",
    title: "Radiance",
    group: "Monitoring",
    icon: Activity,
    view: lazy(() => import("./monitoring/radiance")),
  },
  {
    id: "usage",
    title: "Usage",
    group: "Monitoring",
    icon: ChartColumn,
    reads: [settingsKeys.usage],
    view: lazy(() => import("./monitoring/usage")),
  },
  {
    id: "workers",
    title: "Workers",
    group: "Monitoring",
    icon: Server,
    reads: [settingsKeys.jobs, settingsKeys.cards, keys.services],
    view: lazy(() => import("./monitoring/workers")),
  },
  {
    id: "about",
    title: "About",
    group: "",
    apart: true,
    icon: Info,
    view: lazy(() => import("./studio/about")),
  },
];

/** Dream: an account's Dream records, what waits for its decision and its Taste, A–Z, then its Settings; with Dream off, only Suggestions and Taste. */
export const DREAM: Section[] = [
  {
    id: "discards",
    title: "Discards",
    group: "",
    icon: ArchiveRestore,
    plugins: ["dream"],
    view: of(
      () => import("../dream/discards"),
      (m) => m.Discards,
    ),
  },
  {
    id: "projects",
    title: "Projects",
    group: "",
    icon: FolderKanban,
    plugins: ["dream"],
    view: of(
      () => import("../dream/projects/projects"),
      (m) => m.Projects,
    ),
  },
  {
    id: "suggestions",
    title: "Suggestions",
    group: "",
    icon: Lightbulb,
    plugins: ["dream", "taste"],
    view: lazy(() => import("./dream/suggestions")),
  },
  {
    id: "taste",
    title: "Taste",
    group: "",
    icon: Sparkles,
    plugins: ["taste"],
    view: lazy(() => import("../taste/taste")),
  },
  {
    id: "settings",
    title: "Settings",
    group: "",
    apart: true,
    icon: SettingsIcon,
    plugins: ["dream"],
    view: lazy(() => import("../dream/settings/dream")),
  },
];
