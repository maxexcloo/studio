import { useNavigate } from "@solidjs/router";

import type { ChatConversation } from "../../../api/types.gen";
import { inSession } from "../../../app/openers/trails";
import { wide } from "../../../lib/screen/viewport";
import { current, setCurrent } from "../conversation/current";
import { useDeleteChats } from "../conversation/queries";
import { finished } from "./chat-menu";

/** Deletes chats once confirmed, leaving the open one if it goes. */
export function useRemoveChats() {
  const remove = useDeleteChats();
  const navigate = useNavigate();
  return (list: ChatConversation[]) => {
    if (list.some((c) => c.id === current())) {
      setCurrent(undefined);
      // Straight to New Chat where it shows, as `/chat` would only get there once Studio answers.
      if (!inSession()) navigate(wide() ? "/chat/new" : "/chat", { replace: true, scroll: false });
    }
    const ids = list.map((c) => c.id);
    void remove.mutate(list).then((results) =>
      finished(
        ids,
        ids.filter((_, i) => results[i].status === "rejected"),
      ),
    );
  };
}
