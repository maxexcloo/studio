import { useLocation } from "@solidjs/router";
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { ChatConversation } from "../../../api/types.gen";
import { useAskChat } from "../../../app/openers/handover";
import { noop } from "../../../queries/client/client";
import { toast } from "../../../ui/notices/toast";
import { startAs } from "./setup";

/** The percent of its model's context left at which a chat offers to carry on in a new one. */
const NEARLY_FULL = 10;
export const nearlyFull = (c?: ChatConversation) =>
  c?.roomLeft !== undefined && c.roomLeft <= NEARLY_FULL;

/**
 * Carries a chat on in a new one: New Chat opens on its model, settings and characters with a summary
 * of all it said attached, which the person can read or take off before they send.
 */
export function useCarryOn() {
  const ask = useAskChat();
  const location = useLocation();
  const write = useMutation(() => ({
    mutationFn: ({ id }: ChatConversation) =>
      api.request("POST /api/plugins/chat/conversations/{id}/summary", { params: { id } }),
  }));
  return {
    pending: (id: string) => write.isPending && write.variables?.id === id,
    run: (c: ChatConversation) =>
      void write.mutate(c).then(({ summary }) => {
        const open = () => {
          startAs(c);
          ask({
            text: "",
            placeholder: "What comes next?",
            images: [],
            files: [{ name: `Summary of ${c.title}`, text: summary }],
            characters: c.characters,
          });
        };
        // Whoever has gone elsewhere since stays there.
        if (location.pathname === `/chat/${c.id}`) return open();
        toast(`${c.title} is ready to carry on.`, { action: { label: "Open", onClick: open } });
      }, noop),
  };
}
