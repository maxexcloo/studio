import type { IconNode } from "lucide";
import {
  Bell,
  Box,
  ChartColumn,
  Cloud,
  Images,
  Info,
  Keyboard,
  ListTodo,
  MonitorSmartphone,
  Moon,
  Palette,
  Plug,
  Rss,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  User,
  Users,
  UsersRound,
  Wand,
} from "lucide";
import { type Component, lazy } from "solid-js";

/** Studio's groups, for administrators, A–Z. */
export const STUDIO = ["Generation", "People", "Sources", "Upkeep"] as const;

export type Section = {
  id: string;
  title: string;
  group: "You" | (typeof STUDIO)[number] | "";
  icon: IconNode;
  admin?: boolean;
  /** Hidden when Studio has the one user. */
  accounts?: boolean;
  plugin?: string;
  view: Component;
};

const of = <M>(load: () => Promise<M>, pick: (m: M) => Component) =>
  lazy(() => load().then((m) => ({ default: pick(m) })));
const defaults = () => import("./sections/defaults");
const workers = () => import("./sections/workers");
const usage = () => import("./sections/usage");
const upkeep = () => import("./sections/upkeep");
const configuration = () => import("./sections/configuration");

/** Settings' sections, A–Z within each group: You, then Studio's groups for admins with the Danger Zone last, then Keyboard Shortcuts and About apart. */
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
  },
  {
    id: "sessions",
    title: "Sessions",
    group: "You",
    icon: MonitorSmartphone,
    view: lazy(() => import("./sections/sessions")),
  },
  {
    id: "cloud-credits",
    title: "Cloud Credits",
    group: "Generation",
    icon: Cloud,
    admin: true,
    plugin: "cloud",
    view: of(usage, (m) => m.CloudCredits),
  },
  {
    id: "dream-policy",
    title: "Dream Policy",
    group: "Generation",
    icon: Moon,
    admin: true,
    plugin: "dream",
    view: of(defaults, (m) => m.DreamPolicy),
  },
  {
    id: "model-policy",
    title: "Model Policy",
    group: "Generation",
    icon: ShieldCheck,
    admin: true,
    view: of(defaults, (m) => m.ModelPolicy),
  },
  {
    id: "workers",
    title: "Workers",
    group: "Generation",
    icon: Server,
    admin: true,
    view: of(workers, (m) => m.default),
  },
  {
    id: "groups",
    title: "Groups",
    group: "People",
    icon: UsersRound,
    admin: true,
    accounts: true,
    view: lazy(() => import("./sections/groups")),
  },
  {
    id: "users",
    title: "Users",
    group: "People",
    icon: Users,
    admin: true,
    accounts: true,
    view: lazy(() => import("./sections/users")),
  },
  {
    id: "civitai",
    title: "Civitai",
    group: "Sources",
    icon: Box,
    admin: true,
    plugin: "civitai",
    view: of(configuration, (m) => m.Civitai),
  },
  {
    id: "reddit",
    title: "Reddit",
    group: "Sources",
    icon: Rss,
    admin: true,
    plugin: "reddit",
    view: of(configuration, (m) => m.Reddit),
  },
  {
    id: "configuration",
    title: "Configuration",
    group: "Upkeep",
    icon: SlidersHorizontal,
    admin: true,
    view: of(configuration, (m) => m.default),
  },
  {
    id: "upkeep",
    title: "Gallery Upkeep",
    group: "Upkeep",
    icon: Images,
    admin: true,
    view: of(upkeep, (m) => m.default),
  },
  {
    id: "unfinished",
    title: "Unfinished Items",
    group: "Upkeep",
    icon: ListTodo,
    admin: true,
    view: of(workers, (m) => m.Unfinished),
  },
  {
    id: "usage",
    title: "Usage",
    group: "Upkeep",
    icon: ChartColumn,
    admin: true,
    view: of(usage, (m) => m.default),
  },
  {
    id: "danger",
    title: "Danger Zone",
    group: "Upkeep",
    icon: TriangleAlert,
    admin: true,
    view: of(upkeep, (m) => m.DangerZone),
  },
  {
    id: "shortcuts",
    title: "Keyboard Shortcuts",
    group: "",
    icon: Keyboard,
    view: lazy(() => import("./sections/shortcuts")),
  },
  {
    id: "about",
    title: "About",
    group: "",
    icon: Info,
    view: lazy(() => import("./sections/about")),
  },
];
