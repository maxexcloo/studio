import { useLocation, useNavigate } from "@solidjs/router";

import type { ChatMessage } from "../../api/types.gen";
import { setHandover } from "../../app/openers/handover";
import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { useShortcuts } from "../../lib/keys/shortcuts";
import { wide } from "../../lib/screen/viewport";
import { queryClient } from "../../queries/client/client";
import { cachedMedia, useRating } from "../../queries/media/media";
import { copy } from "../../ui/notices/clipboard";
import { chatKeys, type Thread } from "./cache";
import { shown } from "./current";
import { focusChatSearch } from "./list";
import { useOpenChat } from "./rows";

/** A chat's messages as last read, for keys that act on the latest. */
export const messagesOf = (id: string): ChatMessage[] =>
  queryClient.getQueryData<Thread>(chatKeys.conversation(id))?.messages ?? [];

/** Chat's keys; the message box handles Stop and Edit itself. */
export function ChatKeys() {
  const openChat = useOpenChat();
  const location = useLocation();
  const navigate = useNavigate();
  // Where the list doesn't show beside a chat, the search goes back to it first.
  const search = () => {
    if (wide() || location.pathname === "/chat") return focusChatSearch();
    setHandover(undefined);
    navigate("/chat", { scroll: false });
    requestAnimationFrame(() => requestAnimationFrame(focusChatSearch));
  };
  const rating = useRating();
  // The result tile focused in the messages, which F and D rate.
  const focused = () => {
    const tile = document.activeElement?.closest<HTMLElement>('[role="log"] [data-id]');
    return tile ? cachedMedia(Number(tile.dataset.id)) : undefined;
  };
  const k = SHORTCUTS.Chat;
  useShortcuts("Chat", [
    { ...k.search, inFields: true, run: search },
    { ...k.newChat, inFields: true, run: () => openChat("new") },
    {
      ...k.copy,
      inFields: true,
      run: () => {
        const id = shown();
        const reply = id && messagesOf(id).findLast((m) => m.role === "assistant" && m.content);
        if (reply) void copy(reply.content!);
      },
    },
    k.stop,
    k.edit,
    k.steer,
    k.saveEdit,
    {
      ...k.like,
      run: () => {
        const m = focused();
        if (m) rating.star(m);
      },
    },
    {
      ...k.dislike,
      run: () => {
        const m = focused();
        if (m) rating.hide(m);
      },
    },
  ]);
  return null;
}
