import type { StoreMedia } from "../../api/types.gen";
import type { MediaFilter } from "../../data/core";

/** A viewer opened from a chat: the chat, and the ids of the tool card's results it pages through. */
export type ChatScope = { chat: string; ids: number[] };

/**
 * An item's viewer route, which opens over its gallery page; opened from a chat, it pages through
 * that card's results in the order given and closes back to the chat.
 */
export const viewerPath = (m: Pick<StoreMedia, "id" | "kind">, scope?: ChatScope) =>
  `/${m.kind === "video" ? "videos" : "images"}/${m.id}${
    scope ? `?chat=${scope.chat}&ids=${scope.ids.join(",")}` : ""
  }`;

/** The chat scope a viewer route was opened with. */
export const viewerChat = (search: string): ChatScope | undefined => {
  const p = new URLSearchParams(search),
    chat = p.get("chat");
  return chat
    ? { chat, ids: (p.get("ids") ?? "").split(",").filter(Boolean).map(Number) }
    : undefined;
};
/** Where a viewer closes to: the chat it was opened from, else the item's gallery page. */
export const viewerHome = (kind: string, scope?: ChatScope) =>
  scope ? `/chat/${scope.chat}` : kind === "video" ? "/videos" : "/images";
/** A chat scope's results. */
export const chatFilter = (scope?: ChatScope): MediaFilter | undefined =>
  scope && { id: scope.ids.map(String) };

/** Set when a tile opens the viewer over its chat, so closing steps back instead of adding an entry. */
export const opened = { fromChat: false };

/** Closes a viewer to where it opened from. */
export function closeViewer(
  navigate: (to: string, o: { replace: true }) => void,
  kind: string,
  scope?: ChatScope,
) {
  if (scope && opened.fromChat) history.back();
  else navigate(viewerHome(kind, scope), { replace: true });
  opened.fromChat = false;
}
