import { AudioLines, Film, Image, IterationCw } from "lucide";
import { createSignal } from "solid-js";

import { scrollTop } from "../../lib/taps";
import { hosted } from "../../lib/viewport";
import { hasPlugin, useMe } from "../../queries/settings";
import { PLUGINS } from "./plugins";

/** The owner's page order. */
const ORDER = ["audio", "chat", "images", "videos", "dream", "iterate"] as const;
export type Page = (typeof ORDER)[number];
/** Inside the app the galleries are one tab's segments, so they sit together, in its tabs' order. */
export const PAGES: readonly Page[] = hosted
  ? ["images", "videos", "audio", "dream", "chat", "iterate"]
  : ORDER;
export const isPage = (name: string): name is Page => (PAGES as readonly string[]).includes(name);
/** `plugin` marks a page that goes while that plugin is off. */
export const TABS: Record<Page, { icon: typeof Image; label: string; plugin?: string }> = {
  chat: { ...PLUGINS.chat.tab, plugin: "chat" },
  iterate: { icon: IterationCw, label: "Iterate" },
  images: { icon: Image, label: "Images" },
  videos: { icon: Film, label: "Videos" },
  audio: { icon: AudioLines, label: "Audio" },
  dream: { ...PLUGINS.dream.tab, plugin: "dream" },
};

/** The pages to show: all until Studio says which plugins run. */
export function usePages() {
  const me = useMe();
  return (): Page[] =>
    PAGES.filter((p) => !TABS[p].plugin || !me.isSuccess || hasPlugin(me, TABS[p].plugin));
}

const linked = window.location.pathname.slice(1).split("/")[0] ?? "";
/** The page under any overlay: the page stack shows it and overlays close back to it. Compare counts as Images. */
export const [page, setPage] = createSignal<Page>(isPage(linked) ? linked : "images");
/** The page's last address, as `/chat/<id>` for an open chat. */
export const [pagePlace, setPagePlace] = createSignal(window.location.pathname);
/** Where an overlay closes back to: the page as it was left, such as the chat that was open. */
export const beneath = () => {
  const [, name] = pagePlace().split("/");
  return name === page() ? pagePlace() : `/${page()}`;
};

/** What a layer over the page shows, such as "Models · Administration", for the tab's title. */
export const [layerTitle, setLayerTitle] = createSignal<string>();

/** The top bar's tab indicator, which follows the pages as they slide. */
export const indicator: { el?: HTMLElement } = {};

/** Shared floating dock & pill refs so page swipes animate them in/out 1:1 with the finger. */
export const dockBar: { el?: HTMLElement; wantedOn?: (p: Page) => boolean } = {};
export const floatingChrome: { el?: HTMLElement } = {};

/**
 * The page a tap on another tab slides out, with its address and scroll as they were, until the
 * slide ends.
 */
export const [leaving, setLeaving] = createSignal<{ page: Page; path: string; top: number }>();

/** Each page's scroller, so an empty header tap, the active tab or, with no browser on, the wordmark can scroll it to the top. */
export const scrollers = new Map<Page, HTMLElement>();
export const scrollToTop = (p: Page) => scrollTop(scrollers.get(p));
/** Optional page reset hook called when tapping an already-active page tab (e.g. clearing sort & filters). */
export const resets = new Map<Page, () => boolean>();
