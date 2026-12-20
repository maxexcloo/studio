import type { IconNode } from "lucide";
import {
  Bell,
  Box,
  ChartColumn,
  CircleDashed,
  Cloud,
  Cpu,
  Gauge,
  Info,
  Keyboard,
  MessagesSquare,
  MonitorSmartphone,
  Palette,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  User,
  UserCog,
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
  plugin?: string;
  /** Hidden on touch screens, which have no keyboard to use it with. */
  keyboard?: boolean;
  view: Component;
};

const of = <M>(load: () => Promise<M>, pick: (m: M) => Component) =>
  lazy(() => load().then((m) => ({ default: pick(m) })));
const defaults = () => import("./sections/defaults");
const workers = () => import("./sections/workers");
const usage = () => import("./sections/usage");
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
    plugin: "mcp",
    view: lazy(() => import("./sections/mcp")),
  },
  {
    id: "notifications",
    title: "Notifications",
    group: "You",
    icon: Bell,
    view: lazy(() => import("./sections/notifications")),
    plugin: "push",
  },
  {
    id: "sessions",
    title: "Sessions",
    group: "You",
    icon: MonitorSmartphone,
    view: lazy(() => import("./sections/sessions")),
  },
  {
    id: "civitai",
    title: "Civitai",
    group: "Admin",
    icon: Box,
    plugin: "civitai",
    view: of(configuration, (m) => m.Civitai),
  },
  {
    id: "cloud-credits",
    title: "Cloud Credits",
    group: "Admin",
    icon: Cloud,
    plugin: "cloud",
    view: of(usage, (m) => m.CloudCredits),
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
    id: "groups",
    title: "Groups",
    group: "Admin",
    icon: Users,
    accounts: true,
    view: lazy(() => import("./sections/groups")),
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
    id: "reddit",
    title: "Reddit",
    group: "Admin",
    icon: MessagesSquare,
    plugin: "reddit",
    view: of(configuration, (m) => m.Reddit),
  },
  {
    id: "unfinished",
    title: "Unfinished Items",
    group: "Admin",
    icon: CircleDashed,
    view: of(workers, (m) => m.Unfinished),
  },
  {
    id: "usage",
    title: "Usage",
    group: "Admin",
    icon: ChartColumn,
    view: of(usage, (m) => m.default),
  },
  {
    id: "users",
    title: "Users",
    group: "Admin",
    icon: UserCog,
    accounts: true,
    view: lazy(() => import("./sections/users")),
  },
  {
    id: "workers",
    title: "Workers",
    group: "Admin",
    icon: Cpu,
    view: of(workers, (m) => m.default),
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
