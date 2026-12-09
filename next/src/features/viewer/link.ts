import type { StoreMedia } from "studio-web/types";

/** An item's viewer route, which opens over its gallery page. */
export const viewerPath = (m: Pick<StoreMedia, "id" | "kind">) =>
  `/${m.kind === "video" ? "videos" : "images"}/${m.id}`;
