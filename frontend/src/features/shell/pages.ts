import { Film, Image, MessageSquare, WandSparkles } from "lucide";
import { createSignal, onCleanup, onSettled, untrack } from "solid-js";

import { scrollTop } from "../../lib/taps";
import { hasPlugin, useMe } from "../../queries/settings";

/** The owner's page order. */
export const PAGES = ["chat", "images", "videos", "dream"] as const;
export type Page = (typeof PAGES)[number];
export const isPage = (name: string): name is Page => (PAGES as readonly string[]).includes(name);
/** `plugin` marks a page that goes while that plugin is off. */
export const TABS: Record<Page, { icon: typeof Image; label: string; plugin?: string }> = {
  chat: { icon: MessageSquare, label: "Chat", plugin: "chat" },
  images: { icon: Image, label: "Images" },
  videos: { icon: Film, label: "Videos" },
  dream: { icon: WandSparkles, label: "Dream", plugin: "dream" },
};

/** The pages to show: all until Studio says which plugins run. */
export function usePages() {
  const me = useMe();
  return (): Page[] =>
    PAGES.filter((p) => !TABS[p].plugin || !me.isSuccess || hasPlugin(me, TABS[p].plugin));
}

const linked = window.location.pathname.slice(1).split("/")[0] ?? "";
/** The page under any overlay: the pager shows it and overlays close back to it. Compare counts as Images. */
export const [page, setPage] = createSignal<Page>(isPage(linked) ? linked : "images");

/** Each page's scroller, so the logo, an empty header tap or the active tab can scroll it to the top. */
export const scrollers = new Map<Page, HTMLElement>();
export const scrollToTop = (p: Page) => scrollTop(scrollers.get(p));

const [held, setHeld] = createSignal<Page[]>([]);
/** Whether a page's own horizontal swipes keep the pager from swiping away from it. */
export const holdsSwipes = (p: Page | undefined) => !!p && held().includes(p);
/** Called by a page, or a view within it, whose content takes horizontal swipes, while it shows. */
export function holdSwipes(p: Page) {
  // Once mounted: a signal written while a component renders fails in development.
  onSettled(() => void setHeld((h) => [...h, p]));
  onCleanup(() => setHeld((h) => h.filter((_, i) => i !== h.indexOf(p))));
}

/** Holds the page's swipes while it is mounted. */
export function HoldSwipes(props: { page: Page }) {
  holdSwipes(untrack(() => props.page));
  return null;
}
