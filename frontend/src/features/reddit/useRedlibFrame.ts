// The Redlib frame and its bridge (kubelab apps/base/redlib/bridge.js). Studio asks each page to
// identify itself; the bridge answers with its path, the post it shows and its place in the
// frame's own history, which it keeps in that history entry, so Back and Forward step the frame
// through its real history and know where they stand.
import { useEffect, useRef, useState } from "react";

import { type RedlibKind, type RedlibView, redlibPath, redlibViewPath } from "./redlib";

export type RedlibMedia = { kind: "image" | "video"; path: string };
/** The post a page shows, as the bridge read it from the page. */
export type RedlibPost = {
  id: string;
  title: string;
  author: string;
  subreddit: string;
  media: RedlibMedia[];
};

const postId = /^[a-z0-9]{1,16}$/;
/** How long a loaded page has to identify itself before Studio says it can't. */
const bridgeWait = 8000;

function readPost(id: unknown, value: unknown): RedlibPost | undefined {
  if (typeof id !== "string" || !postId.test(id) || !value || typeof value !== "object") return;
  const { title, author, subreddit, media } = value as Record<string, unknown>;
  const text = (field: unknown) => (typeof field === "string" ? field : "");
  return {
    id,
    title: text(title),
    author: text(author),
    subreddit: text(subreddit),
    media: (Array.isArray(media) ? media : []).filter(
      (entry): entry is RedlibMedia =>
        (entry?.kind === "image" || entry?.kind === "video") && typeof entry.path === "string",
    ),
  };
}

function identify(
  frame: HTMLIFrameElement | null,
  origin: string,
  room: number,
  extra: object = {},
) {
  frame?.contentWindow?.postMessage(
    { type: "studio:redlib:identify", theme: { "browser-room": `${room}px` }, ...extra },
    origin,
  );
}

/**
 * The frame's page and history: `index` is the frame's history entry within this visit, `last`
 * the furthest one Forward reaches.
 */
export function useRedlibFrame(origin: string, views: Record<RedlibKind, RedlibView>) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<{ path: string; post?: RedlibPost }>();
  const [history, setHistory] = useState({ index: -1, last: -1 });
  const index = useRef(history.index);
  index.current = history.index;
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  // A page that never identifies itself has no bridge to import through.
  const [silent, setSilent] = useState(false);
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), []);
  const [room, setRoom] = useState(0);
  const send = (message: object) => frame.current?.contentWindow?.postMessage(message, origin);

  useEffect(() => {
    const listen = ({ origin: sender, source, data }: MessageEvent) => {
      if (sender !== origin || source !== frame.current?.contentWindow) return;
      if (data?.type !== "studio:redlib:post" || typeof data.entry !== "number") return;
      const path = redlibPath(data.path);
      if (!path) return;
      const { entry, fresh } = data as { entry: number; fresh?: boolean };
      clearTimeout(waiting.current);
      setSilent(false);
      setReady(true);
      setPage({ path, post: readPost(data.postId, data.post) });
      // A new page drops the entries ahead of it, as the frame's history does.
      setHistory(({ last }) => ({ index: entry, last: fresh ? entry : Math.max(last, entry) }));
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [origin]);

  useEffect(() => {
    if (!loading) identify(frame.current, origin, room);
  }, [loading, origin, room]);

  return {
    frame,
    page,
    loading,
    /** The first page has identified itself, so the frame can show. */
    ready,
    /** The page loaded but its bridge didn't answer. */
    silent,
    /** Frame history entries behind the current one, which closing steps back past. */
    depth: Math.max(history.index, 0),
    setRoom,
    back: history.index > 0 ? () => window.history.back() : undefined,
    forward: history.index < history.last ? () => window.history.forward() : undefined,
    /** Opens a page in the frame as a new entry of its history; the page shown reloads. */
    open: (path: string) => {
      setLoading(true);
      if (path === page?.path) send({ type: "studio:redlib:reload" });
      else frame.current!.contentWindow!.location.href = new URL(path, origin).href;
    },
    refresh: () => {
      setLoading(true);
      send({ type: "studio:redlib:reload" });
    },
    onLoad: () => {
      setLoading(false);
      setPage(undefined);
      clearTimeout(waiting.current);
      waiting.current = setTimeout(() => {
        setSilent(true);
        setReady(true);
      }, bridgeWait);
      identify(frame.current, origin, room, {
        // A page the frame hasn't seen takes the entry after the current one.
        entry: index.current + 1,
        site: origin,
        views: {
          front: redlibViewPath({ kind: "front", base: "/" }, views.front),
          subreddit: redlibViewPath({ kind: "subreddit", base: "" }, views.subreddit),
          user: redlibViewPath({ kind: "user", base: "" }, views.user),
        },
      });
    },
  };
}
