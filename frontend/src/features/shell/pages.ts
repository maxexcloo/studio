import { Film, Image, MessageSquare, WandSparkles } from "lucide";
import { createSignal, onCleanup } from "solid-js";

import { desktop } from "../../lib/viewport";
import { hasPlugin, useMe } from "../../queries/settings";
import { reducedMotion } from "../../theme/motion";

/** The owner's page order. */
const PAGES = ["chat", "images", "videos", "dream"] as const;
export type Page = (typeof PAGES)[number];
export const isPage = (name: string): name is Page => (PAGES as readonly string[]).includes(name);
export const TABS: Record<Page, { icon: typeof Image; label: string }> = {
  chat: { icon: MessageSquare, label: "Chat" },
  images: { icon: Image, label: "Images" },
  videos: { icon: Film, label: "Videos" },
  dream: { icon: WandSparkles, label: "Dream" },
};

/** Pages that belong to a plugin and go while it is off. */
const PLUGIN: Partial<Record<Page, string>> = { chat: "chat", dream: "dream" };
/** The pages to show: all until Studio says which plugins run. */
export function usePages() {
  const me = useMe();
  return (): Page[] => PAGES.filter((p) => !PLUGIN[p] || !me.isSuccess || hasPlugin(me, PLUGIN[p]));
}

const linked = window.location.pathname.slice(import.meta.env.BASE_URL.length).split("/")[0] ?? "";
/** The page under any overlay: the pager shows it and overlays close back to it. Compare counts as Images. */
export const [page, setPage] = createSignal<Page>(isPage(linked) ? linked : "images");

/** Each page's scroller, so the logo, an empty header tap or the active tab can scroll it to the top. */
export const scrollers = new Map<Page, HTMLElement>();
export const scrollTop = (el: HTMLElement | undefined) =>
  el?.scrollTo({ top: 0, behavior: reducedMotion.matches ? "instant" : "smooth" });
/**
 * A bar's tap-to-top, as on iOS: a tap on its empty space, outside any control. A native listener,
 * because iOS sends no click to a delegated one on a non-interactive element.
 */
export const tapToTop = (scroller: () => HTMLElement | undefined) => (el: HTMLElement) =>
  el.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("button, a")) scrollTop(scroller());
  });
export const scrollToTop = (p: Page) => scrollTop(scrollers.get(p));

const [held, setHeld] = createSignal<Page[]>([]);
/** Whether a page's own horizontal swipes keep the pager from swiping away from it. */
export const holdsSwipes = (p: Page | undefined) => !!p && held().includes(p);
/** Called by a page, or a view within it, whose content takes horizontal swipes, while it shows. */
export function holdSwipes(p: Page) {
  setHeld((h) => [...h, p]);
  onCleanup(() => setHeld((h) => h.filter((_, i) => i !== h.indexOf(p))));
}

let pager: HTMLElement | undefined;
export const setPager = (el: HTMLElement) => (pager = el);
/** Slides the phone pager between the conversation list and Chat; desktop has no list slot. */
export const showConversations = (show: boolean) =>
  !desktop() && pager?.scrollTo({ left: show ? 0 : pager.clientWidth, behavior: "smooth" });
