import { createSignal } from "solid-js";

import type { StoreMedia } from "../api/types.gen";

/**
 * A draft handed to Chat from elsewhere, such as Chat About This on an item: its text, images and
 * text files attach as they would from the composer, and `send` sends it as a new chat's first message.
 */
export const [handover, setHandover] = createSignal<{
  text: string;
  /** Suggests what to ask, without writing it. */
  placeholder?: string;
  images: number[];
  files?: { name: string; text: string }[];
  send?: boolean;
}>();
/** The most pictures handed to Chat with items; the rest go by their records alone. */
const SEEN = 4;
/**
 * Hands Chat gallery items: which results they are and how each was made, with the first few
 * pictures, so "this one" or "all of these" reaches them.
 */
export const chatAbout = (items: StoreMedia[]) =>
  setHandover({
    text: "",
    placeholder:
      items.length === 1 ? "What would make this better?" : "What should change in these?",
    images: items
      .filter((m) => m.kind === "image")
      .slice(0, SEEN)
      .map((m) => m.id),
    files: [
      {
        name: items.length === 1 ? `Gallery item ${items[0]!.id}` : `${items.length} gallery items`,
        text: JSON.stringify(
          items.map((m) => ({
            mediaId: m.id,
            kind: m.kind,
            title: m.title || undefined,
            prompt: m.prompt,
            model: m.model,
            settings: m.settings,
            notes: m.notes || undefined,
          })),
        ),
      },
    ],
  });
