// Tells of what finished while the app was hidden or offline, once, as it returns: "3 New Images ·
// 1 Reply Ready" in the shell's pill, new items only in their own gallery, whose press picks them
// out there, or else opens the chat.
import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import type { Away } from "../../data/core";
import { count } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { away } from "../../queries/events";
import { lastCreated } from "../../queries/media";
import { browsing, SOURCES } from "../browse/open";
import { highlight, revealTile } from "../gallery/reveal";
import { GALLERIES, kindAt, type Kind } from "../gallery/state";
import { layerTitle, page, TABS } from "./pages";

const NOUNS: Record<Kind, string> = {
  image: "New Image",
  video: "New Video",
  audio: "New Audio Clip",
};
const READY: Record<Kind, string> = {
  image: "Image Ready",
  video: "Video Ready",
  audio: "Audio Clip Ready",
};
let skipUntil = 0;

/** What finished while away, for the shell's pill, until shown, left behind or ten seconds on. */
const [news, setNews] = createSignal<{ message: string; show: () => void }>();
export { news as awayNotice };

/** A push tap that brings the app back has already said what finished, so that return tells nothing. */
export const skipAway = () => {
  skipUntil = Date.now() + 10_000;
};

/** The path Studio shows: the desktop composer stays docked over its page. */
const shownPath = (pathname: string) =>
  desktop() && pathname.startsWith("/create") ? `/${page()}` : pathname;

/** What to tell of: new items only in the gallery showing, where a press finds them, and no reply in the chat already open. */
function awayNews(a: Away, gallery?: Kind, openChat?: string) {
  const media = a.media.filter(
    (m): m is StoreMedia & { kind: Kind } => m.kind === gallery && m.origin !== "dream",
  );
  const replies = a.replies.filter((id) => id !== openChat);
  const parts: string[] = [];
  for (const kind of Object.keys(NOUNS) as Kind[]) {
    const n = media.filter((m) => m.kind === kind).length;
    if (n) parts.push(count(n, NOUNS[kind]));
  }
  if (replies.length) parts.push(count(replies.length, "Reply Ready", "Replies Ready"));
  return { media, message: parts.join(" · "), replies };
}

/** The shell's pill for what finished: its press opens the newest in its gallery, the lot picked out. */
function useNews() {
  const location = useLocation();
  const navigate = useNavigate();
  let timer = 0;
  // Going elsewhere puts it away.
  createEffect(
    () => location.pathname,
    () => void setNews(undefined),
  );
  return (message: string, media: (StoreMedia & { kind: Kind })[], chat?: string) => {
    setNews({
      message,
      show: () => {
        setNews(undefined);
        const newest = media[0];
        if (!newest) return navigate(`/chat/${chat}`);
        navigate(GALLERIES[newest.kind], { scroll: false });
        highlight(media.map((m) => m.id));
        revealTile(newest.id);
      },
    });
    clearTimeout(timer);
    timer = window.setTimeout(() => setNews(undefined), 10_000);
  };
}

export function useAwayNotice() {
  const location = useLocation();
  const tell = useNews();
  // A browser's header is its own: what finished waits until Studio shows again.
  let told: Away | undefined;
  createEffect(
    () => [away(), browsing()] as const,
    ([a, browser]) => {
      if (!a || a === told || browser) return;
      told = a;
      if (Date.now() < skipUntil) return;
      const chat = /^\/chat\/([^/]+)/.exec(location.pathname)?.[1];
      const { media, message, replies } = awayNews(a, kindAt(shownPath(location.pathname)), chat);
      if (message) tell(message, media, replies[0]);
    },
  );
}

/**
 * A composer result that lands while Studio shows another page says so in the same pill, "Image
 * Ready". Iterate and Chat show their own results in place, and Dream's deck takes no notices.
 */
export function useReadyNotice() {
  const location = useLocation();
  const tell = useNews();
  createEffect(lastCreated, (m) => {
    if (!m || document.hidden || m.hidden || m.origin !== "composer" || m.originRef) return;
    if (!(m.kind in READY) || browsing()) return;
    const kind = m.kind as Kind;
    // A gallery shows the result itself.
    const shown = shownPath(location.pathname);
    if (shown === GALLERIES[kind] || shown.startsWith("/dream")) return;
    tell(READY[kind], [{ ...m, kind }]);
  });
}

/**
 * The tab's title names what shows, "Videos · Studio". While Studio is hidden it counts what
 * finished first, "(2) Videos · Studio", as the service worker's notifications tell it
 * (`pwa/sw.ts`); showing Studio again clears the count.
 */
export function useTitle() {
  const [waiting, setWaiting] = createSignal(0);
  createEffect(
    () => {
      const source = browsing();
      const name = source ? SOURCES[source] : (layerTitle() ?? TABS[page()].label);
      return `${waiting() ? `(${waiting()}) ` : ""}${name} · Studio`;
    },
    (title) => void (document.title = title),
  );
  const told = (e: MessageEvent<{ waiting?: number }>) => {
    if (e.data?.waiting !== undefined) setWaiting(document.hidden ? e.data.waiting : 0);
  };
  const shown = () => {
    if (!document.hidden) setWaiting(0);
  };
  navigator.serviceWorker?.addEventListener("message", told);
  document.addEventListener("visibilitychange", shown);
  onCleanup(() => {
    navigator.serviceWorker?.removeEventListener("message", told);
    document.removeEventListener("visibilitychange", shown);
  });
}
