import { useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";

/**
 * A draft handed to Chat from elsewhere, such as Chat About This on an item: its text, images and
 * text files attach as they would from the composer, the new chat keeps its characters, and `send`
 * sends it as the first message.
 */
type Handover = {
  text: string;
  /** Suggests what to ask, without writing it. */
  placeholder?: string;
  images: number[];
  files?: { name: string; text: string }[];
  characters?: number[];
  send?: boolean;
};
export const [handover, setHandover] = createSignal<Handover>();
/** Opens a new chat on a draft handed to it. */
export function useAskChat() {
  const navigate = useNavigate();
  return (draft: Handover) => {
    setHandover(draft);
    navigate("/chat/new");
  };
}
/** The most pictures handed to Chat with items; the rest go by their records alone. */
const SEEN = 4;
/**
 * A draft about gallery items: which results they are and how each was made, with the first few
 * pictures, so "this one" or "all of these" reaches them.
 */
export const chatAbout = (items: StoreMedia[]): Handover => ({
  text: "",
  placeholder: items.length === 1 ? "What would make this better?" : "What should change in these?",
  images: items
    .filter((m) => m.kind === "image")
    .slice(0, SEEN)
    .map((m) => m.id),
  files: [
    {
      name: items.length === 1 ? items[0]!.title || "Item" : `${items.length} Items`,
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
