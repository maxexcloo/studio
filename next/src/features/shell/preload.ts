import type { Page } from "./pages";

/** Fetches a page's chunk ahead of the tap, on hover or focus of its tab. */
const chunks: Partial<Record<Page, () => Promise<unknown>>> = {
  chat: () => import("../chat/chat"),
  dream: () => import("../dream/dream"),
};
export const preload = (p: Page) => void chunks[p]?.();
