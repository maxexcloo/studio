import type { IconNode } from "lucide";
import {
  Bell,
  Info,
  Keyboard,
  MonitorSmartphone,
  Palette,
  Plug,
  ShieldCheck,
  User,
  Wand,
} from "lucide";
import { type Component, lazy } from "solid-js";

export type Section = {
  id: string;
  title: string;
  group: "You" | "";
  icon: IconNode;
  admin?: boolean;
  plugin?: string;
  /** Hidden on touch screens, which have no keyboard to use it with. */
  keyboard?: boolean;
  view?: Component;
};

export type AdminSection = {
  id: string;
  title: string;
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

/** Top-level Settings sections: You, one Admin entry for administrators, then Keyboard Shortcuts and About. */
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
    id: "admin",
    title: "Admin",
    group: "",
    icon: ShieldCheck,
    admin: true,
  },
  {
    id: "shortcuts",
    title: "Keyboard Shortcuts",
    group: "",
    icon: Keyboard,
    keyboard: true,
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

/** All administrator sections, folded inside the single Admin entry (each keeps its direct route). */
export const ADMIN_SECTIONS: AdminSection[] = [
  {
    id: "workers",
    title: "Workers",
    view: of(workers, (m) => m.default),
  },
  {
    id: "configuration",
    title: "Configuration",
    view: of(configuration, (m) => m.default),
  },
  {
    id: "studio-defaults",
    title: "Defaults",
    view: of(defaults, (m) => m.StudioDefaults),
  },
  {
    id: "model-policy",
    title: "Model Policy",
    view: of(defaults, (m) => m.ModelPolicy),
  },
  {
    id: "groups",
    title: "Groups",
    accounts: true,
    view: lazy(() => import("./sections/groups")),
  },
  {
    id: "users",
    title: "Users",
    accounts: true,
    view: lazy(() => import("./sections/users")),
  },
  {
    id: "upkeep",
    title: "Gallery Upkeep",
    view: of(upkeep, (m) => m.default),
  },
  {
    id: "unfinished",
    title: "Unfinished Items",
    view: of(workers, (m) => m.Unfinished),
  },
  {
    id: "problems",
    title: "Problems",
    view: lazy(() => import("./sections/problems")),
  },
  {
    id: "usage",
    title: "Usage",
    view: of(usage, (m) => m.default),
  },
  {
    id: "performance",
    title: "Performance",
    view: lazy(() => import("./sections/performance")),
  },
  {
    id: "cloud-credits",
    title: "Cloud Credits",
    plugin: "cloud",
    view: of(usage, (m) => m.CloudCredits),
  },
  {
    id: "civitai",
    title: "Civitai",
    plugin: "civitai",
    view: of(configuration, (m) => m.Civitai),
  },
  {
    id: "reddit",
    title: "Reddit",
    plugin: "reddit",
    view: of(configuration, (m) => m.Reddit),
  },
];
