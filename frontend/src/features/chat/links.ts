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
export const chatAbout = (m: StoreMedia) =>
  setHandover({ text: "", placeholder: "What would make this better?", images: [m.id] });
