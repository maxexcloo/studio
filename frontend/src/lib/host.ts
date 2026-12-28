/**
 * The bridge to Studio Web (`apple-web/`), the native app around this one. The web says where it is
 * and what its bars hold; the app draws them, and sends presses back to the very controls they stand
 * for, so a screen marks its bar (`hostBar`) and does nothing else. A browser loads none of what does
 * the work (`features/shell/hosted.tsx`), and every call here does nothing there.
 */
import type { IconNode } from "lucide";

/** What stands in for the web's menus, questions and bars inside the app, loaded before anything renders. */
export let host: typeof import("../features/shell/hosted") | undefined;
export const loadHost = () => import("../features/shell/hosted").then((m) => void (host = m));

/** Notes which icon a drawing's first shape came from, so the app can show its symbol. */
export const drew = (shape: Element | undefined, icon: IconNode) => host?.drew(shape, icon);
/**
 * Marks a bar whose controls the app draws in its place: `top` in the navigation bar,
 * `account` for the shell's own.
 */
export const hostBar = (kind: "account" | "top" | undefined) => host?.hostBar(kind);
/** Has the app's bars step aside while `on` holds, returning as what covers the page starts to close. */
export const useHostCover = (on: () => boolean) => host?.useHostCover(on, "sheet");

/** A control in one of the web's bars, as the app draws it. */
export type HostItem = {
  id: string;
  label: string;
  /** Its words, where it shows any. */
  text?: string;
  /** The SF Symbol for its icon. */
  symbol?: string;
  /** The menu it opens, which the app asks for as it opens its own. */
  menu?: string;
  role?: "account" | "activity" | "primary";
  on?: boolean;
  danger?: boolean;
  disabled?: boolean;
  badge?: string;
  /** A share done, 0 to 1. */
  progress?: number;
  picture?: string;
};
export type HostSearch = { id: string; label: string; text: string };
export type HostSegments = {
  value: string;
  options: { id: string; label: string; symbol?: string }[];
};
export type HostRow = {
  /** What a pick sends back; its place in the list last read. */
  id: number;
  label: string;
  detail?: string;
  hint?: string;
  symbol?: string;
  section?: string;
  divider?: boolean;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  stays?: boolean;
  rows?: HostRow[];
  /** Its rows are read as it opens. */
  lazy?: boolean;
  split?: boolean;
};
export type HostRect = { x: number; y: number; width: number; height: number };
export type HostTheme = { accent: string; background: string; dark: boolean; mode: string };
export type HostState = {
  /** The tab, and what lies over it, deepest last. */
  place: string;
  places: string[];
  stack: string[];
  title: string;
  /** A line under the title, such as a comparison's counts. */
  subtitle?: string;
  /** The menu its title opens, such as Settings' sections. */
  titleMenu?: string;
  items: HostItem[];
  search?: HostSearch;
  segments?: HostSegments;
  badges: Record<string, number>;
  /** What covers the page, so the app's bars step aside. */
  cover: "" | "sheet" | "viewer";
  /** Whether the tab bar shows. */
  tabs: boolean;
  /** How much of the page's foot a message box or a bar takes, which a notice stands over. */
  foot?: number;
};
/** What the web sends, by name, and what the app answers. */
export type HostMessages = {
  state: [HostState, void];
  theme: [HostTheme, void];
  signedOut: [Record<string, never>, void];
  ready: [Record<string, never>, void];
  painted: [Record<string, never>, void];
  menu: [{ id: string; rect: HostRect; rows: HostRow[] }, void];
  /** A finger on something with a menu. */
  touch: [{ rect: HostRect; radius: number }, void];
  ask: [{ title: string; message: string; action: string; danger: boolean }, boolean];
  notice: [{ id: string; message: string; kind: string; action?: string }, void];
  /** Whether the server is answering. */
  connection: [{ status: "live" | "reconnecting" | "offline" }, void];
};
