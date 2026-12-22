import { FolderKanban } from "lucide";

import { useAttachChat, useProjectChats, useProjects } from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { choice } from "../../ui/menu-items";

/**
 * A chat's Project row: the project whose brief its replies keep to, chosen from the account's
 * projects. Nothing while Dream is off or there is no project.
 */
export function useProjectMenu(chat: () => string): () => MenuItem[] {
  const me = useMe();
  const on = () => hasPlugin(me, "dream");
  const projects = useProjects(on);
  const chats = useProjectChats(on);
  const attach = useAttachChat();
  return () => {
    const list = (on() && projects.data) || [];
    const current = chats.data?.find((c) => c.chatId === chat())?.projectId;
    const row: MenuItem = {
      ...choice(
        "Project",
        <Icon of={FolderKanban} />,
        [{ label: "None", value: 0 }, ...list.map((p) => ({ label: p.name, value: p.id }))],
        current ?? 0,
        (project) => attach.mutate({ chat: chat(), project: project || undefined }),
      ),
      description: "Keeps this chat to a project's brief.",
    };
    // No row without a project to choose.
    return [row].slice(0, list.length);
  };
}
