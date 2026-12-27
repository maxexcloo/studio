import { useNavigate } from "@solidjs/router";
import { ArrowUpRight, FolderKanban } from "lucide";

import { useAttachChat, useProjectChats, useProjects } from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { choice } from "../../ui/menu-items";

/**
 * Each chat's Dream Project row: the project whose brief its replies keep to, chosen from the account's
 * projects, then a row that opens it. Nothing while Dream is off or there is no project.
 */
export function useProjectMenu(): (chat: string) => MenuItem[] {
  const me = useMe();
  const on = () => hasPlugin(me, "dream");
  const projects = useProjects(on);
  const chats = useProjectChats(on);
  const attach = useAttachChat();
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
    const open = {
      label: "Open Dream Project",
      icon: <Icon of={ArrowUpRight} />,
      onSelect: () => navigate(`/dream-settings/projects?project=${current}`),
    };
    // No row without a project to choose, nor one to open without one chosen.
    return [row, open].slice(0, !list.length ? 0 : current ? 2 : 1);
  };
}
