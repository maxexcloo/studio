// Tells of what finished while the app was hidden or offline, once, as it returns: "3 New Images ·
// 1 Reply Ready" in the shell's pill, whose press opens the newest in its gallery, picked out, or
// else the chat.
import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import type { Away } from "../../data/core";
import { count } from "../../lib/format";
import { away } from "../../queries/events";
import { browsing } from "../browse/open";
import { highlight, revealTile } from "../gallery/reveal";
import { GALLERIES, type Kind } from "../gallery/state";
import { page } from "./pages";

const NOUNS: Record<Kind, string> = {
  image: "New Image",
  video: "New Video",
  audio: "New Audio Clip",
};
let skipUntil = 0;

/** What finished while away, for the shell's pill, until shown, left behind or ten seconds on. */
const [news, setNews] = createSignal<{ message: string; show: () => void }>();
export { news as awayNotice };

/** A push tap that brings the app back has already said what finished, so that return tells nothing. */
export const skipAway = () => {
  skipUntil = Date.now() + 10_000;
};

/** What to tell of: Dream's own work only on Dream, and no reply in the chat already open. */
function awayNews(a: Away, onDream: boolean, openChat?: string) {
  const media = a.media.filter(
    (m): m is StoreMedia & { kind: Kind } => m.kind in NOUNS && (onDream || m.origin !== "dream"),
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

export function useAwayNotice() {
  const location = useLocation();
  const navigate = useNavigate();
  // A browser's header is its own: what finished waits until Studio shows again.
  let told: Away | undefined;
  let timer = 0;
  createEffect(
    () => [away(), browsing()] as const,
    ([a, browser]) => {
      if (!a || a === told || browser) return;
      told = a;
      if (Date.now() < skipUntil) return;
      const chat = /^\/chat\/([^/]+)/.exec(location.pathname)?.[1];
      const { media, message, replies } = awayNews(a, page() === "dream", chat);
      if (!message) return;
      setNews({
        message,
        show: () => {
          setNews(undefined);
          const newest = media[0];
          if (!newest) return navigate(`/chat/${replies[0]}`);
          navigate(GALLERIES[newest.kind], { scroll: false });
          highlight(media.map((m) => m.id));
          revealTile(newest.id);
        },
      });
      clearTimeout(timer);
      timer = window.setTimeout(() => setNews(undefined), 10_000);
    },
  );
  // Going elsewhere puts it away.
  createEffect(
    () => location.pathname,
    () => void setNews(undefined),
  );
}

/**
 * While Studio is hidden its tab title counts what finished, "(2) Studio", as the service worker's
 * notifications tell it (`pwa/sw.ts`); showing Studio again clears it.
 */
export function useAwayTitle() {
  const name = document.title;
  const told = (e: MessageEvent<{ waiting?: number }>) => {
    if (e.data?.waiting === undefined) return;
    document.title = e.data.waiting && document.hidden ? `(${e.data.waiting}) ${name}` : name;
  };
  const shown = () => {
    if (!document.hidden) document.title = name;
  };
  navigator.serviceWorker?.addEventListener("message", told);
  document.addEventListener("visibilitychange", shown);
  onCleanup(() => {
    navigator.serviceWorker?.removeEventListener("message", told);
    document.removeEventListener("visibilitychange", shown);
  });
}
