import { useNavigate } from "react-router";
import type { StoreMedia } from "studio-web/types";

import { usePhone } from "../../ui/usePhone";
import { usePlugin } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";

/** Unsent text by conversation ID, or `new` for a new chat; ChatThread shares it. */
export const useChatDrafts = () => useRemembered<Record<string, string>>("chat-drafts", {});

/**
 * Chat About This: a new chat naming the gallery item, which chat's tools read by its number,
 * waiting to be sent. Null while chat is off.
 */
export function useChatAbout() {
  const chat = usePlugin("chat");
  const phone = usePhone();
  const navigate = useNavigate();
  const [, setDrafts] = useChatDrafts();
  if (!chat) return null;
  return (item: StoreMedia) => {
    setDrafts((drafts) => ({ ...drafts, new: `About gallery ${item.kind} ${item.id}: ` }));
    void navigate(phone ? "/chat/new" : "/chat");
  };
}
