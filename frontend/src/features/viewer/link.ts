import type { StoreMedia } from "../../api/types.gen";
import type { MediaFilter } from "../../data/core";

/**
 * An item's viewer route, which opens over its gallery page; opened from a chat, it pages through
 * that chat's results and closes back to it.
 */
export const viewerPath = (m: Pick<StoreMedia, "id" | "kind">, chat?: string) =>
  `/${m.kind === "video" ? "videos" : "images"}/${m.id}${chat ? `?chat=${chat}` : ""}`;

/** The chat a viewer route was opened from. */
export const viewerChat = (search: string) => new URLSearchParams(search).get("chat") ?? undefined;
/** Where a viewer closes to: the chat it was opened from, else the item's gallery page. */
export const viewerHome = (kind: string, chat?: string) =>
  chat ? `/chat/${chat}` : kind === "video" ? "/videos" : "/images";
/** A chat's results, which a viewer opened from it pages through. */
export const chatFilter = (kind: "image" | "video", chat?: string): MediaFilter | undefined =>
  chat ? { kind, origin: ["chat"], "origin-ref": chat } : undefined;
