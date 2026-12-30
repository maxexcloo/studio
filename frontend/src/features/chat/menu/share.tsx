import { useQuery } from "@tanstack/solid-query";
import { Copy, Globe, Link, Link2Off, RefreshCw, Share } from "lucide";

import { api } from "../../../api/client";
import type { ChatConversation } from "../../../api/types.gen";
import { shareKeys } from "../../../data/plugin-cache/shares";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { queryClient, ready, reportError, shared } from "../../../queries/client/client";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { copyMenu } from "../../../ui/menus/menu-items";
import { copy } from "../../../ui/notices/clipboard";
import { toast } from "../../../ui/notices/toast";

/** The account's public chat links, read once for every chat's menu; none while Shares is off. */
export const useChatLinks = shared(() => {
  const me = useMe();
  return useQuery(
    () => ({
      queryKey: shareKeys.chats,
      queryFn: () => api.request("GET /api/plugins/shares/chats"),
      enabled: hasPlugin(me, "shares"),
    }),
    () => queryClient,
  );
});

/** The addresses made since Studio opened, which it can't show again without its signing key. */
const made = new Map<string, string>();
onAccountReset(() => made.clear());
const linkKey = (l: { chatId: string; createdAt: number }) => `${l.chatId}:${l.createdAt}`;

const save = async (chat: string) => {
  const link = await api.request("POST /api/plugins/shares/chats/{chat}", { params: { chat } });
  if (link.url) made.set(linkKey(link), link.url);
  void queryClient.invalidateQueries({ queryKey: shareKeys.chats });
  return link.url ?? "";
};
/** Makes a chat's link and copies it, handed over as a promise, as Safari takes a copy only within the tap. */
function share(chat: string) {
  const url = save(chat);
  const text = url.then((u) => new Blob([u], { type: "text/plain" }));
  let writing: Promise<void>;
  try {
    writing = navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
  } catch (error) {
    writing = Promise.reject(error);
  }
  void writing.then(
    () => toast.success("Public link copied."),
    () =>
      url.then(
        (u) =>
          navigator.clipboard.writeText(u).then(
            () => toast.success("Public link copied."),
            () => toast.error("The link is made. Copy it from the chat's menu."),
          ),
        reportError,
      ),
  );
}

/** The address of a chat's public link, where it has one Studio can show. */
const publicUrl = (link?: { chatId: string; createdAt: number; url?: string }) =>
  link && (link.url ?? made.get(linkKey(link)));

/** The chat's own address and, where it is public, its public link, under Copy. */
export function copyLinks(c: ChatConversation): MenuItem {
  const links = hasPlugin(useMe(), "shares") ? ready(useChatLinks()) : undefined;
  const url = publicUrl(links?.find((l) => l.chatId === c.id));
  return copyMenu(
    [
      {
        label: "Chat Link",
        icon: <Icon of={Link} />,
        onSelect: () => void copy(`${location.origin}/chat/${c.id}`),
      },
      ...(url
        ? [{ label: "Public Link", icon: <Icon of={Globe} />, onSelect: () => void copy(url) }]
        : []),
    ],
    <Icon of={Copy} />,
  );
}

/**
 * A chat's public link in its menu: Share… until it has one, then Update Link in its place, with Revoke Link
 * apart for the red rows. Its page stays as the chat was, so what is said later is public only by choice.
 */
export function shareRows(c: ChatConversation): { share: MenuItem[]; revoke: MenuItem[] } {
  if (!hasPlugin(useMe(), "shares")) return { share: [], revoke: [] };
  const links = ready(useChatLinks());
  const link = links?.find((l) => l.chatId === c.id);
  const noCommitted = c.status === "running" && !c.preview;
  if (!link)
    return {
      revoke: [],
      share: [
        {
          label: "Share…",
          description: "Makes a page anyone can read.",
          icon: <Icon of={Share} />,
          disabled: noCommitted || !links,
          onSelect: () =>
            confirmAction({
              title: "Share Chat",
              action: "Share",
              body: "Anyone with the link can read this chat without signing in: its title, the messages so far, and the pictures and videos attached to them or made in them. Your name, file names, the model's thinking, tool details and other versions aren't shown. Later messages, pictures and videos join only when you choose Update Link, and Revoke Link takes the page down.",
              run: () => share(c.id),
            }),
        },
      ],
    };
  return {
    share: [
      {
        label: "Update Link",
        slot: "Share…",
        description: "Adds what came since.",
        icon: <Icon of={RefreshCw} />,
        disabled: noCommitted,
        onSelect: () =>
          void save(c.id).then(() => toast.success("Public link updated."), reportError),
      },
    ],
    revoke: [
      {
        label: "Revoke Link",
        icon: <Icon of={Link2Off} />,
        danger: true,
        onSelect: () =>
          void api
            .request("DELETE /api/plugins/shares/chats/{chat}", { params: { chat: c.id } })
            .then(() => {
              void queryClient.invalidateQueries({ queryKey: shareKeys.chats });
              toast.success("Public link revoked.");
            }, reportError),
      },
    ],
  };
}
