import { useMutation } from "@tanstack/react-query";
import { type Location, useLocation, useNavigate } from "react-router";

import { post } from "../../api";
import type { MediaItem } from "../../types";
import { useAccount } from "../auth/AccountGate";

/** Studio's page for a chat site path (`/c/new?prompt=…`), as `/chat/c/new?prompt=…`. */
export const chatPath = (path: string) => `/chat${path}`;

/** MCP session and placeholder IDs are not LibreChat conversation addresses. */
export function chatConversationPath(conversation?: string) {
  return conversation && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(conversation)
    ? chatPath(`/c/${conversation}`)
    : null;
}

export const isChatPath = (pathname: string) => /^\/chat(?:\/|$)/.test(pathname);

/** The chat site's page for a Studio chat link. */
export function chatSitePage(chatUrl: string, { pathname, search, hash }: Location) {
  const page = new URL(chatUrl);
  page.pathname = `${page.pathname.replace(/\/+$/, "")}${pathname.slice("/chat".length)}`;
  page.search = search;
  page.hash = hash;
  return page;
}

/**
 * Chat About This: a new chat whose prompt holds the result's public link, which the chat also
 * takes as the result, waiting to be sent. Null without a chat site.
 */
export function useChatAbout(item: MediaItem) {
  const chatUrl = useAccount().data?.chatUrl;
  const navigate = useNavigate();
  const location = useLocation();
  const link = useMutation({
    mutationFn: () =>
      post<{ link: string }>(`/api/gallery/items/${encodeURIComponent(item.id)}/link`),
    onSuccess: ({ link }) =>
      navigate(chatPath(`/c/new?${new URLSearchParams({ prompt: link })}`), {
        state: { chatBackground: location },
      }),
  });
  return chatUrl ? link : null;
}
