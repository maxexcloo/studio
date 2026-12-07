import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { chatQueries } from "studio-web/chat";
import { compareQueries } from "studio-web/compare";
import { dreamViews } from "studio-web/dream";
import type { StoreMedia } from "studio-web/types";

import { usePlugin } from "../auth/AccountGate";
import { originLabel, origins } from "./origins";

/** Where Open leads: a Studio page, or the page an import came from. */
export type ThreadLink = { label: string; to?: string; href?: string };

type Item = Pick<StoreMedia, "origin" | "originDetail" | "originRef">;

const web = (ref: string) => (/^https?:\/\//.test(ref) ? ref : undefined);

/** The page an origin's thread opens, if any; `chat` marks an MCP thread imported as a chat. */
function threadLink(
  { origin, originRef: ref }: Item,
  plugin: boolean,
  chat: boolean,
): ThreadLink | undefined {
  if (!ref) return undefined;
  if ((origin === "chat" && plugin) || chat) return { label: "Open Chat", to: `/chat/${ref}` };
  if (origin === "compare" && plugin) return { label: "Open Comparison", to: `/compare/${ref}` };
  if (origin === "dream" && plugin) return { label: "Open Project", to: `/dream/projects/${ref}` };
  if (origin === "reddit" && web(ref)) return { label: "Open Post", href: ref };
  if ((origin === "import" || origin === "civitai") && web(ref))
    return { label: "Open Page", href: ref };
}

/**
 * An item's origin as its chip names it: "Chat · Fox Ideas" from the owning plugin's cached
 * chats, comparisons or Dream projects, else its outside name, with the link to its thread. An
 * MCP item's LibreChat conversation imported as a chat names and opens that chat. With the plugin
 * off, the origin alone shows.
 */
export function useOriginThread(item: Item) {
  const { origin, originRef: ref = "" } = item;
  const plugin = usePlugin(origin);
  const id = Number(ref);
  const wanted = (kind: string) => plugin && Boolean(ref) && origin === kind;
  const chatPlugin = usePlugin("chat");
  const chats = useInfiniteQuery({
    ...chatQueries.conversations(),
    enabled: chatPlugin && Boolean(ref) && (origin === "chat" || origin === "mcp"),
  });
  const chat = chats.data?.pages
    .flatMap((page) => page.items ?? [])
    .find((each) => each.id === ref);
  const comparison = useQuery({
    ...compareQueries.comparison(id),
    enabled: wanted("compare") && id > 0,
  });
  const projects = useQuery({ ...dreamViews.projects(), enabled: wanted("dream") });
  const thread =
    origin === "chat" || origin === "mcp"
      ? chat?.title
      : origin === "compare"
        ? comparison.data?.title
        : origin === "dream"
          ? projects.data?.projects?.find((project) => project.id === id)?.name
          : undefined;
  return {
    icon: (origins[origin] ?? origins.composer!).icon,
    label: originLabel(item, thread),
    link: threadLink(item, plugin, origin === "mcp" && Boolean(chat)),
  };
}
