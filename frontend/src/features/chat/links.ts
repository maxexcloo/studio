import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router";

import { post } from "../../api";
import type { MediaItem } from "../../types";
import { useAccount } from "../auth/AccountGate";

/** Studio's page for a chat site path (`/c/new?prompt=…`), as `/chat/c/new?prompt=…`. */
export const chatPath = (path: string) => `/chat${path}`;

/**
 * Chat About This: a new chat whose prompt holds the result's public link, which the chat also
 * takes as the result, waiting to be sent. Null without a chat site.
 */
export function useChatAbout(item: MediaItem) {
  const chatUrl = useAccount().data?.chatUrl;
  const navigate = useNavigate();
  const link = useMutation({
    mutationFn: () =>
      post<{ link: string }>(`/api/gallery/items/${encodeURIComponent(item.id)}/link`),
    onSuccess: ({ link }) => navigate(chatPath(`/c/new?${new URLSearchParams({ prompt: link })}`)),
  });
  return chatUrl ? link : null;
}
