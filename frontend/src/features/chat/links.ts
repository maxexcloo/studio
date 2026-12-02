import { useMutation } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";

import { post } from "../../api";
import type { MediaItem } from "../../types";
import { useAccount } from "../auth/AccountGate";

/** Studio's page for a chat site path (`/c/new?prompt=…`), as `/chat/c/new?prompt=…`. */
export const chatPath = (path: string) => `/chat${path}`;

/** The chat site's page for the current `/chat…` location, or null elsewhere or without one. */
export function useChatPage() {
  const chatUrl = useAccount().data?.chatUrl;
  const { pathname, search } = useLocation();
  if (!chatUrl || !/^\/chat(?:\/|$)/.test(pathname)) return null;
  const page = new URL(chatUrl);
  page.pathname = `${page.pathname.replace(/\/+$/, "")}${pathname.slice("/chat".length)}`;
  page.search = search;
  return page;
}

// A signed-out frame can't sign in (the identity provider refuses frames), so Open Chat signs in
// in its own tab and the frame reloads once Studio's tab is back.
let away = false;
export const leaveForChat = () => {
  away = true;
};
export const backFromChat = () => {
  const was = away;
  away = false;
  return was;
};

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
