import { Film, Image, IterationCw } from "lucide";
import { createSignal } from "solid-js";

import { scrollTop } from "../../lib/gestures/taps";
import { leftAt, onLeave } from "../../lib/history/left";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { moved } from "./moved";
import { PLUGINS } from "./plugins";

/** The owner's page order. */
export const PAGES = ["chat", "images", "videos", "dream", "storyboard"] as const;
export type Page = (typeof PAGES)[number];
const isPage = (name: string): name is Page => (PAGES as readonly string[]).includes(name);
/** The page an address is on, if any: an Iterate session is on Chat's. */
export const pageOf = (path: string): Page | undefined => {
  const name = path.split("/")[1] ?? "";
  return name === "iterate" ? "chat" : isPage(name) ? name : undefined;
};
type Tab = { icon: typeof Image; label: string; plugin?: string };
/** `plugin` marks a page that goes while that plugin is off. */
export const TABS: Record<Page, Tab> = {
  chat: PLUGINS.chat.tab,
  images: { icon: Image, label: "Images" },
  videos: { icon: Film, label: "Videos" },
  dream: { ...PLUGINS.dream.tab, plugin: "dream" },
  storyboard: { ...PLUGINS.storyboard.tab, plugin: "storyboard" },
};

/** Whether chats are on: Chat's page holds Iterate's sessions alone while they aren't, under their name. */
export function useChatOn() {
  const me = useMe();
  return () => !me.isSuccess || hasPlugin(me, "chat");
}
/** A page's tab as it shows now. */
export function useTabs() {
  const chat = useChatOn();
  return (p: Page): Tab =>
    p === "chat" && !chat() ? { icon: IterationCw, label: "Iterate" } : TABS[p];
}

/** The pages to show: all until Studio says which plugins run. */
export function usePages() {
  const me = useMe();
  return (): Page[] =>
    PAGES.filter((p) => !TABS[p].plugin || !me.isSuccess || hasPlugin(me, TABS[p].plugin));
}

// What a layer covered is found beneath it again after a reload.
const { pathname } = window.location;
const start = pageOf(pathname) ? pathname : moved(leftAt<string>("page") ?? pathname);
const first = pageOf(start) ?? "images";
/** The page under any overlay: the page stack shows it and overlays close back to it. Compare counts as Images. */
const [page, setPage] = createSignal<Page>(first);
export { page };
let asked = first,
  backTo: Page | undefined;
/**
 * Shows a page, noting whether it is gone back to. A fetch under way can hold the change for many
 * frames, long after `returning` has ended, so what draws the change asks `wentBackTo`.
 */
export const showPage = (to: Page, back = false) => {
  if (back) backTo = to;
  else if (to !== asked) backTo = undefined;
  asked = to;
  setPage(to);
};
/** Whether the page last asked for, when `p`, is gone back to, so it is drawn whole at once. */
export const wentBackTo = (p: Page) => backTo === p;
/**
 * The page last put in the page's flow, with the window at its place. It trails `page` from the moment
 * that changes until a slide's hold on the page is let go (`features/shell/page-swipe.ts`): until then
 * the page is still fixed beside the last one and the window still at that one's place, so nothing
 * measures where it lies.
 */
export const [landed, setLanded] = createSignal<Page>(first);
/** The page's last address, as `/chat/<id>` for an open chat or `/iterate/<id>` for a session. */
export const [pagePlace, setPagePlace] = createSignal(start);
onLeave("page", () => beneath());
/** Where an overlay closes back to: the page as it was left, such as the chat that was open. */
export const beneath = () => (pageOf(pagePlace()) === page() ? pagePlace() : `/${page()}`);

/** What a layer over the page shows, such as "Models · Administration", for the tab's title. */
export const [layerTitle, setLayerTitle] = createSignal<string>();

/** The top bar's tab indicator, which follows the pages as they slide. */
export const indicator: { el?: HTMLElement } = {};

/**
 * The page a tap on another tab slides out, with its address and scroll as they were, until the
 * slide ends.
 */
export const [leaving, setLeaving] = createSignal<{ page: Page; path: string; top: number }>();

/** While the pages slide, the one nearest the middle. */
export const [front, setFront] = createSignal<Page>();
/** The page whose bars show: they stay still as pages slide beneath them, and change over once. */
export const barPage = () => front() ?? leaving()?.page ?? page();

/** Each page's scroller, so an empty header tap, the active tab or, with no browser on, the wordmark can scroll it to the top. */
export const scrollers = new Map<Page, HTMLElement>();
export const scrollToTop = (p: Page) => scrollTop(scrollers.get(p));
/** Optional page reset hook called when tapping an already-active page tab (e.g. clearing sort & filters). */
export const resets = new Map<Page, () => boolean>();
