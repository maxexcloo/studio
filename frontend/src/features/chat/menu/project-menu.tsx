import { useNavigate } from "@solidjs/router";
import { ArrowUpRight, FolderKanban, Plus } from "lucide";

import { openNewProject, plainDraft, type Written } from "../../../app/openers/new-project";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { queryClient } from "../../../queries/client/client";
import {
  briefFrom,
  useAttachChat,
  useProjectChats,
  useProjects,
  useWrites,
} from "../../../queries/plugins/projects";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { choice } from "../../../ui/menus/menu-items";
import { readWhole } from "../conversation/cache";

/** A new project's brief from what was asked for in a chat, its latest requests first. */
async function briefOf(chat: string): Promise<Written> {
  const { conversation, messages } = await readWhole(queryClient, chat);
  const asked = (messages ?? []).flatMap((m) =>
    m.role === "user" && m.content ? [m.content] : [],
  );
  return {
    description: await briefFrom(
      [
        `Carry on this chat: ${conversation.title}`,
        conversation.instructions && `Its instructions: ${conversation.instructions}`,
        `What was asked for, latest first:\n${asked
          .toReversed()
          .map((text) => `- ${text.slice(0, 1000)}`)
          .join("\n")}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    ),
  };
}

/**
 * Each chat's Dream Project row: the project whose brief its replies keep to, chosen from the account's
 * projects or a new one, then a row that opens it. Nothing while Dream is off.
 */
export function useProjectMenu(): (chat: string) => MenuItem[] {
  const me = useMe();
  const on = () => hasPlugin(me, "dream");
  const projects = useProjects(on);
  const chats = useProjectChats(on);
  const attach = useAttachChat();
  const writes = useWrites();
  const navigate = useNavigate();
  return (chat) => {
    // Read only once loaded, so a row's menu never suspends the chat list.
    const list = on() && projects.isSuccess ? projects.data : [];
    const current = chats.isSuccess
      ? chats.data.find((c) => c.chatId === chat)?.projectId
      : undefined;
    const row = choice(
      "Dream Project",
      <Icon of={FolderKanban} />,
      [{ label: "None", value: 0 }, ...list.map((p) => ({ label: p.name, value: p.id }))],
      current ?? 0,
      (project) => attach.mutate({ chat, project: project || undefined }),
    );
    row.items = [
      ...(row.items as MenuItem[]),
      {
        label: "New Project…",
        icon: <Icon of={Plus} />,
        divider: true,
        onSelect: () =>
          openNewProject({
            draft: plainDraft(),
            write: writes() ? () => briefOf(chat) : undefined,
            onCreated: (p) => attach.mutate({ chat, project: p.id }),
          }),
      },
    ];
    const open = {
      label: "Open Dream Project",
      icon: <Icon of={ArrowUpRight} />,
      onSelect: () => navigate(`/dream-settings/projects?project=${current}`),
    };
    return [row, open].slice(0, !on() ? 0 : current ? 2 : 1);
  };
}
