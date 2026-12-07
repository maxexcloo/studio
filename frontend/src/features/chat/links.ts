import { useNavigate } from "react-router";
import type { StoreMedia } from "studio-web/types";

import { usePhone } from "../../ui/usePhone";
import { usePlugin } from "../auth/AccountGate";

/** Navigation state that gives a new chat its unsent text, which ChatThread keeps as its draft. */
export type ChatDraftState = { draft: string };

/**
 * Chat About This: a new chat naming the gallery item, which chat's tools read by its number,
 * waiting to be sent. Null while chat is off.
 */
export function useChatAbout() {
  const chat = usePlugin("chat");
  const phone = usePhone();
  const navigate = useNavigate();
  if (!chat) return null;
  return (item: StoreMedia) =>
    void navigate(phone ? "/chat/new" : "/chat", {
      state: { draft: `About gallery ${item.kind} ${item.id}: ` } satisfies ChatDraftState,
    });
}
