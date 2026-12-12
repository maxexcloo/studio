import type { StoreMedia } from "../../api/types.gen";

/** An item's viewer route, which opens over its gallery page. */
export const viewerPath = (m: Pick<StoreMedia, "id" | "kind">) =>
  `/${m.kind === "video" ? "videos" : "images"}/${m.id}`;
