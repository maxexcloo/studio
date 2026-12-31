// Tells of what finished while the app was hidden or offline, once, as it returns: "3 New Images"
// in the Images gallery, "1 Reply Ready" in Chat, never on another page or view.
import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { browsing, SOURCES } from "../../app/browse/browsing";
import {
  choices,
  galleryAt,
  kindAt,
  output,
  transient,
  type Kind,
} from "../../app/gallery/gallery-state";
import { setAwayNotice } from "../../app/pages/away-notice";
import { layerTitle, page, useTabs } from "../../app/pages/pages";
import { holdsKind, VIDEO_AUDIO } from "../../data/cache/queries";
import type { Away } from "../../data/changes/away";
import { desktop } from "../../lib/screen/viewport";
import { count } from "../../lib/values/format";
import { away } from "../../queries/account/events";
import { activeCount } from "../gallery/filters/filters";
import { highlight, revealTile } from "../gallery/tile/reveal";

const NOUNS = {
  image: "New Image",
  video: "New Video",
  audio: "New Audio Clip",
};
type Made = StoreMedia & { kind: keyof typeof NOUNS };
let skipUntil = 0;

/** A push tap that brings the app back has already said what finished, so that return tells nothing. */
export const skipAway = () => {
  skipUntil = Date.now() + 10_000;
};

/** The path Studio shows: the desktop composer stays docked over its page. */
const shownPath = (pathname: string) =>
  desktop() && pathname.startsWith("/create") ? `/${page()}` : pathname;

/** True when a gallery shows its plain newest-first list, where new items land at the top. */
const plainGallery = (kind: Kind) => {
  const c = choices(kind);
  return (
    c.view === "all" &&
    c.sort === "newest" &&
    !c.q.trim() &&
    !activeCount(c) &&
    !Object.keys(transient(kind)).length
  );
};

/** What to tell of: new items only in their own plain gallery, and replies only in Chat (not the chat already open). */
function awayNews(a: Away, gallery?: Kind, onChat?: boolean, openChat?: string) {
  const kinds = gallery === "video" ? output("video") || VIDEO_AUDIO : gallery;
  const media =
    gallery && plainGallery(gallery)
      ? a.media.filter((m): m is Made => holdsKind(kinds, m.kind) && m.origin !== "dream")
      : [];
  const replies = onChat ? a.replies.filter((id) => id !== openChat) : [];
  const parts: string[] = [];
  for (const kind of Object.keys(NOUNS) as Made["kind"][]) {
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
    () => void setAwayNotice(undefined),
  );
  return (message: string, media: Made[], chat?: string) => {
    setAwayNotice({
      message,
      show: () => {
        setAwayNotice(undefined);
        const newest = media[0];
        if (!newest) return navigate(`/chat/${chat}`);
        navigate(galleryAt(newest.kind), { scroll: false });
        highlight(media.map((m) => m.id));
        revealTile(newest.id);
      },
    });
    clearTimeout(timer);
    timer = window.setTimeout(() => setAwayNotice(undefined), 10_000);
  };
}

export function useAwayNotice() {
  const location = useLocation();
  const tell = useNews();
  let told: Away | undefined;
  createEffect(
    () => [away(), browsing()] as const,
    ([a, browser]) => {
      if (!a || a === told) return;
      told = a;
      if (browser || Date.now() < skipUntil) return;
      const shown = shownPath(location.pathname);
      const onChat = shown === "/chat" || shown.startsWith("/chat/");
      const chat = /^\/chat\/([^/]+)/.exec(shown)?.[1];
      const { media, message, replies } = awayNews(a, kindAt(shown), onChat, chat);
      if (message) tell(message, media, replies[0]);
    },
  );
}

/**
 * The tab's title names what shows, "Videos · Studio". While Studio is hidden it counts what
 * finished first, "(2) Videos · Studio", as the service worker's notifications tell it
 * (`pwa/sw.ts`); showing Studio again clears the count.
 */
export function useTitle() {
  const [waiting, setWaiting] = createSignal(0);
  const tabOf = useTabs();
  createEffect(
    () => {
      const source = browsing();
      const name = source ? SOURCES[source] : (layerTitle() ?? tabOf(page()).label);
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
