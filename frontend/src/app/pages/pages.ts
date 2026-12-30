import { AudioLines, Film, Image, IterationCw } from "lucide";
import { createEffect, createMemo, createSignal } from "solid-js";

import { scrollTop } from "../../lib/gestures/taps";
import { leftAt, onLeave } from "../../lib/history/left";
import { persisted } from "../../lib/saved/persisted";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { shared } from "../../queries/client/client";
import { usePageCounts } from "../../queries/media/media";
import { useMediaModels } from "../../queries/models/models";
import { audioShows } from "./audio-shows";
import { PLUGINS } from "./plugins";

/** The owner's page order. */
export const PAGES = ["audio", "chat", "images", "videos", "dream", "iterate"] as const;
export type Page = (typeof PAGES)[number];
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

/** Whether Audio showed when Studio was last open, so its tab doesn't come or go as the page loads. */
const [last, setLast] = persisted("audio-page", { shown: true });
/** Whether the gallery holds any audio or a model can make some; until both are known, as last time. */
const audible = shared(() => {
  const counts = usePageCounts(() => "audio"),
    models = useMediaModels();
  const now = createMemo(() =>
    audioShows(
      counts.isSuccess ? counts.data : undefined,
      models.loaded("audio").length,
      models.settled(),
    ),
  );
  createEffect(now, (shown) => {
    if (shown !== undefined && shown !== last.shown) setLast({ shown });
  });
  return () => now() ?? last.shown;
});

/** The pages to show: all until Studio says which plugins run, but Audio only while there is any, or it is open. */
export function usePages() {
  const me = useMe();
  const audio = audible();
  return (): Page[] =>
    PAGES.filter((p) =>
      p === "audio"
        ? audio() || page() === p
        : !TABS[p].plugin || !me.isSuccess || hasPlugin(me, TABS[p].plugin),
    );
}

const named = (path: string) => path.split("/")[1] ?? "";
// What a layer covered is found beneath it again after a reload.
const { pathname } = window.location;
const start = isPage(named(pathname)) ? pathname : (leftAt<string>("page") ?? pathname);
const first = named(start);
/** The page under any overlay: the page stack shows it and overlays close back to it. Compare counts as Images. */
export const [page, setPage] = createSignal<Page>(isPage(first) ? first : "images");
/**
 * The page last put in the page's flow, with the window at its place. It trails `page` from the moment
 * that changes until a slide's hold on the page is let go (`features/shell/page-swipe.ts`): until then
 * the page is still fixed beside the last one and the window still at that one's place, so nothing
 * measures where it lies.
 */
export const [landed, setLanded] = createSignal<Page>(isPage(first) ? first : "images");
/** The page's last address, as `/chat/<id>` for an open chat. */
export const [pagePlace, setPagePlace] = createSignal(start);
onLeave("page", () => beneath());
/** Where an overlay closes back to: the page as it was left, such as the chat that was open. */
export const beneath = () => {
  const [, name] = pagePlace().split("/");
  return name === page() ? pagePlace() : `/${page()}`;
};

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
