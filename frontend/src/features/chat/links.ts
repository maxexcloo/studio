import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";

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
/** Hands Chat a gallery item: which result it is and how it was made, with the picture when it is one. */
export const chatAbout = (m: StoreMedia) =>
  setHandover({
    text: "",
    placeholder: "What would make this better?",
    images: m.kind === "image" ? [m.id] : [],
    files: [
      {
        name: `Gallery item ${m.id}`,
        text: JSON.stringify({
          mediaId: m.id,
          kind: m.kind,
          title: m.title || undefined,
          prompt: m.prompt,
          model: m.model,
          settings: m.settings,
          notes: m.notes || undefined,
        }),
      },
    ],
  });
