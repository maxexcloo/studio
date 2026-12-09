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
  Sparkles,
  TriangleAlert,
  User,
  Users,
  UsersRound,
  Wand,
} from "lucide";
import { type Component, lazy } from "solid-js";

export type Section = {
  id: string;
  title: string;
  group: "You" | "Studio" | "";
  icon: IconNode;
  admin?: boolean;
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

/** Settings' sections in order: You, then Studio for admins, then Shortcuts and About apart. */
export const SECTIONS: Section[] = [
  {
    id: "account",
    title: "Account",
    group: "You",
    icon: User,
    view: lazy(() => import("./sections/account")),
  },
  {
    id: "sessions",
    title: "Sessions",
    group: "You",
    icon: MonitorSmartphone,
    view: lazy(() => import("./sections/sessions")),
  },
  {
    id: "appearance",
    title: "Appearance",
    group: "You",
    icon: Palette,
    view: lazy(() => import("./sections/appearance")),
  },
  {
    id: "notifications",
    title: "Notifications",
    group: "You",
    icon: Bell,
    view: lazy(() => import("./sections/notifications")),
  },
  {
    id: "taste",
    title: "Taste",
    group: "You",
    icon: Sparkles,
    plugin: "taste",
    view: lazy(() => import("../taste/taste")),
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
    id: "configuration",
    title: "Configuration",
    group: "Studio",
    icon: SlidersHorizontal,
    admin: true,
    view: of(configuration, (m) => m.default),
  },
  {
    id: "defaults",
    title: "Defaults",
    group: "Studio",
    icon: Wand,
    admin: true,
    view: of(defaults, (m) => m.default),
  },
  {
    id: "dream-policy",
    title: "Dream Policy",
    group: "Studio",
    icon: Moon,
    admin: true,
    plugin: "dream",
    view: of(defaults, (m) => m.DreamPolicy),
  },
  {
    id: "users",
    title: "Users",
    group: "Studio",
    icon: Users,
    admin: true,
    view: lazy(() => import("./sections/users")),
  },
  {
    id: "groups",
    title: "Groups",
    group: "Studio",
    icon: UsersRound,
    admin: true,
    view: lazy(() => import("./sections/groups")),
  },
  {
    id: "model-policy",
    title: "Model Policy",
    group: "Studio",
    icon: ShieldCheck,
    admin: true,
    view: of(defaults, (m) => m.ModelPolicy),
  },
  {
    id: "workers",
    title: "Workers",
    group: "Studio",
    icon: Server,
    admin: true,
    view: of(workers, (m) => m.default),
  },
  {
    id: "unfinished",
    title: "Unfinished Items",
    group: "Studio",
    icon: ListTodo,
    admin: true,
    view: of(workers, (m) => m.Unfinished),
  },
  {
    id: "cloud-credits",
    title: "Cloud Credits",
    group: "Studio",
    icon: Cloud,
    admin: true,
    plugin: "cloud",
    view: of(usage, (m) => m.CloudCredits),
  },
  {
    id: "usage",
    title: "Usage",
    group: "Studio",
    icon: ChartColumn,
    admin: true,
    view: of(usage, (m) => m.default),
  },
  {
    id: "reddit",
    title: "Reddit",
    group: "Studio",
    icon: Rss,
    admin: true,
    plugin: "reddit",
    view: of(configuration, (m) => m.Reddit),
  },
  {
    id: "civitai",
    title: "Civitai",
    group: "Studio",
    icon: Box,
    admin: true,
    plugin: "civitai",
    view: of(configuration, (m) => m.Civitai),
  },
  {
    id: "upkeep",
    title: "Gallery Upkeep",
    group: "Studio",
    icon: Images,
    admin: true,
    view: of(upkeep, (m) => m.default),
  },
  {
    id: "danger",
    title: "Danger Zone",
    group: "Studio",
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
