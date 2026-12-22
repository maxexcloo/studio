import type { IconNode } from "lucide";
import {
  Bell,
  Box,
  ChartColumn,
  ChartLine,
  Compass,
  Cpu,
  Gauge,
  Info,
  Keyboard,
  Palette,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  Tags,
  TriangleAlert,
  User,
  Users,
  Wand,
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
const defaults = () => import("./sections/defaults");
const upkeep = () => import("./sections/upkeep");
const configuration = () => import("./sections/configuration");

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
    id: "defaults",
    title: "Defaults",
    group: "You",
    icon: Wand,
    view: of(defaults, (m) => m.default),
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
    view: lazy(() => import("./sections/models")),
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
    id: "browse",
    title: "Browse",
    group: "Admin",
    icon: Compass,
    plugins: ["civitai", "reddit"],
    view: of(configuration, (m) => m.Browse),
  },
  {
    id: "configuration",
    title: "Configuration",
    group: "Admin",
    icon: SlidersHorizontal,
    view: of(configuration, (m) => m.default),
  },
  {
    id: "studio-defaults",
    title: "Defaults",
    group: "Admin",
    icon: Wand,
    view: of(defaults, (m) => m.StudioDefaults),
  },
  {
    id: "upkeep",
    title: "Gallery Upkeep",
    group: "Admin",
    icon: Wrench,
    view: of(upkeep, (m) => m.default),
  },
  {
    id: "metadata",
    title: "Metadata",
    group: "Admin",
    icon: Tags,
    view: lazy(() => import("./sections/metadata")),
  },
  {
    id: "model-policy",
    title: "Model Policy",
    group: "Admin",
    icon: ShieldCheck,
    view: of(defaults, (m) => m.ModelPolicy),
  },
  {
    id: "performance",
    title: "Performance",
    group: "Admin",
    icon: Gauge,
    view: lazy(() => import("./sections/performance")),
  },
  {
    id: "problems",
    title: "Problems",
    group: "Admin",
    icon: TriangleAlert,
    view: lazy(() => import("./sections/problems")),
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
