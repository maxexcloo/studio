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

import { keys, settingsKeys } from "../../data/core";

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
const models = () => import("./sections/models");
const upkeep = () => import("./sections/upkeep");

/** Settings: an account's own, A–Z, then Keyboard Shortcuts and Stats. */
export const SETTINGS: Section[] = [
  {
    id: "account",
    title: "Account",
    group: "",
    icon: User,
    view: lazy(() => import("./sections/account")),
  },
  {
    id: "appearance",
    title: "Appearance",
    group: "",
    icon: Palette,
    view: lazy(() => import("./sections/appearance")),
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
    view: lazy(() => import("./sections/chat")),
  },
  {
    id: "connections",
    title: "Connections",
    group: "",
    icon: Cable,
    plugins: ["civitai"],
    view: lazy(() => import("./sections/civitai")),
  },
  {
    id: "mcp",
    title: "MCP",
    group: "",
    icon: Plug,
    plugins: ["mcp"],
    view: lazy(() => import("./sections/mcp")),
  },
  {
    id: "models",
    title: "Models",
    group: "",
    icon: Box,
    view: of(models, (m) => m.default),
  },
  {
    id: "notifications",
    title: "Notifications",
    group: "",
    icon: Bell,
    view: lazy(() => import("./sections/notifications")),
    plugins: ["push"],
  },
  {
    id: "shortcuts",
    title: "Keyboard Shortcuts",
    group: "",
    apart: true,
    icon: Keyboard,
    keyboard: true,
    view: lazy(() => import("./sections/shortcuts")),
  },
  {
    id: "stats",
    title: "Stats",
    group: "",
    apart: true,
    icon: ChartLine,
    view: lazy(() => import("./sections/stats")),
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
    view: of(models, (m) => m.StudioChat),
  },
  {
    id: "connections",
    title: "Connections",
    group: "Administration",
    icon: Cable,
    view: lazy(() => import("./sections/connections")),
  },
  {
    id: "dream",
    title: "Dream",
    group: "Administration",
    icon: WandSparkles,
    plugins: ["dream"],
    view: of(models, (m) => m.StudioDream),
  },
  {
    id: "generation",
    title: "Generation",
    group: "Administration",
    icon: Box,
    view: of(models, (m) => m.Generation),
  },
  {
    id: "groups",
    title: "Groups",
    group: "Administration",
    icon: UsersRound,
    accounts: true,
    view: lazy(() => import("./sections/groups")),
  },
  {
    id: "plugins",
    title: "Plugins",
    group: "Administration",
    icon: Puzzle,
    view: lazy(() => import("./sections/plugins")),
  },
  {
    id: "upkeep",
    title: "Upkeep",
    group: "Administration",
    icon: Wrench,
    view: of(upkeep, (m) => m.default),
  },
  {
    id: "users",
    title: "Users",
    group: "Administration",
    icon: User,
    accounts: true,
    view: lazy(() => import("./sections/users")),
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
      () => import("./sections/library-models"),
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
    view: lazy(() => import("./sections/performance")),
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
    view: lazy(() => import("./sections/radiance")),
  },
  {
    id: "usage",
    title: "Usage",
    group: "Monitoring",
    icon: ChartColumn,
    reads: [settingsKeys.usage],
    view: lazy(() => import("./sections/usage")),
  },
  {
    id: "workers",
    title: "Workers",
    group: "Monitoring",
    icon: Server,
    reads: [settingsKeys.jobs, settingsKeys.cards, keys.services],
    view: lazy(() => import("./sections/workers")),
  },
  {
    id: "about",
    title: "About",
    group: "",
    apart: true,
    icon: Info,
    view: lazy(() => import("./sections/about")),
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
      () => import("../dream/projects"),
      (m) => m.Projects,
    ),
  },
  {
    id: "suggestions",
    title: "Suggestions",
    group: "",
    icon: Lightbulb,
    plugins: ["dream", "taste"],
    view: lazy(() => import("./sections/suggestions")),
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
    view: lazy(() => import("./sections/dream")),
  },
];
