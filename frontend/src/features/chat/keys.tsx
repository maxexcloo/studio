import { useLocation, useNavigate } from "@solidjs/router";

import { setHandover } from "../../app/openers/handover";
import { inSession } from "../../app/openers/trails";
import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { useShortcuts } from "../../lib/keys/shortcuts";
import { wide } from "../../lib/screen/viewport";
import { cachedMedia, useRating } from "../../queries/media/media";
import { copy } from "../../ui/notices/clipboard";
import { shown } from "./conversation/current";
import { useOpenChat } from "./conversation/open-chat";
import { messagesOf } from "./conversation/queries";
import { focusChatSearch } from "./list/list";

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
        const id = !inSession() && shown();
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
