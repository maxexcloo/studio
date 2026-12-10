import { createSignal } from "solid-js";
import type { StoreMedia } from "studio-web/types";

/** A draft handed to Chat from elsewhere, such as Chat About This on an item. */
export const [handover, setHandover] = createSignal<{ text: string; images: number[] }>();
export const chatAbout = (m: StoreMedia) =>
  setHandover({ text: "What would make this better?", images: [m.id] });
