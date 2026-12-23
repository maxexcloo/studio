import type { IconNode } from "lucide";
import {
  Bell,
  Bookmark,
  Box,
  ChartColumn,
  ChartLine,
  Cpu,
  Gauge,
  Info,
  Keyboard,
  WandSparkles,
  Palette,
  Plug,
  Puzzle,
  User,
  Users,
  Wrench,
} from "lucide";
import { type Component, lazy } from "solid-js";

export type Section = {
  id: string;
  title: string;
  /** Admin's are for administrators only. */
  group: "You" | "Admin" | "";
  icon: IconNode;
  /** Hidden when Studio has the one user. */
  accounts?: boolean;
  /** Shown while any of these plugins runs. */
  plugins?: string[];
  /** Hidden on touch screens, which have no keyboard to use it with. */
  keyboard?: boolean;
  view: Component;
};

const of = <M>(load: () => Promise<M>, pick: (m: M) => Component) =>
  lazy(() => load().then((m) => ({ default: pick(m) })));
const models = () => import("./sections/models");
const upkeep = () => import("./sections/upkeep");

/** Where a section that has gone now lives, for links made before it moved. */
export const MOVED: Record<string, string> = {
  browse: "plugins",
  configuration: "plugins",
  defaults: "models",
  metadata: "upkeep",
  "studio-defaults": "studio-models",
};

/** Settings' sections: You, Admin, then the rest, each A–Z. */
export const SECTIONS: Section[] = [
  {
    id: "account",
    title: "Account",
    group: "You",
    icon: User,
    view: lazy(() => import("./sections/account")),
  },
  {
    id: "appearance",
    title: "Appearance",
    group: "You",
    icon: Palette,
    view: lazy(() => import("./sections/appearance")),
  },
  {
    id: "civitai",
    title: "Civitai",
    group: "You",
    icon: Bookmark,
    plugins: ["civitai"],
    view: lazy(() => import("./sections/civitai")),
  },
  {
    id: "dream",
    title: "Dream",
    group: "You",
    icon: WandSparkles,
    plugins: ["dream"],
    view: lazy(() => import("./sections/dream")),
  },
  {
    id: "mcp",
    title: "MCP",
    group: "You",
    icon: Plug,
    plugins: ["mcp"],
    view: lazy(() => import("./sections/mcp")),
  },
  {
    id: "models",
    title: "Models",
    group: "You",
    icon: Box,
    view: of(models, (m) => m.default),
  },
  {
    id: "notifications",
    title: "Notifications",
    group: "You",
    icon: Bell,
    view: lazy(() => import("./sections/notifications")),
    plugins: ["push"],
  },
  {
    id: "stats",
    title: "Stats",
    group: "You",
    icon: ChartLine,
    view: lazy(() => import("./sections/stats")),
  },
  {
    id: "accounts",
    title: "Accounts",
    group: "Admin",
    icon: Users,
    accounts: true,
    view: lazy(() => import("./sections/accounts")),
  },
  {
    id: "studio-models",
    title: "Models",
    group: "Admin",
    icon: Box,
    view: of(models, (m) => m.StudioModels),
  },
  {
    id: "performance",
    title: "Performance",
    group: "Admin",
    icon: Gauge,
    view: lazy(() => import("./sections/performance")),
  },
  {
    id: "plugins",
    title: "Plugins",
    group: "Admin",
    icon: Puzzle,
    view: lazy(() => import("./sections/plugins")),
  },
  {
    id: "upkeep",
    title: "Upkeep",
    group: "Admin",
    icon: Wrench,
    view: of(upkeep, (m) => m.default),
  },
  {
    id: "usage",
    title: "Usage",
    group: "Admin",
    icon: ChartColumn,
    view: lazy(() => import("./sections/usage")),
  },
  {
    id: "workers",
    title: "Workers",
    group: "Admin",
    icon: Cpu,
    view: lazy(() => import("./sections/workers")),
  },
  {
    id: "about",
    title: "About",
    group: "",
    icon: Info,
    view: lazy(() => import("./sections/about")),
  },
  {
    id: "shortcuts",
    title: "Keyboard Shortcuts",
    group: "",
    icon: Keyboard,
    keyboard: true,
    view: lazy(() => import("./sections/shortcuts")),
  },
];
