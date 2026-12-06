import { ActionIcon, Menu } from "@mantine/core";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";

import { menuWidth } from "../../theme";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { NameDialog } from "../gallery/NameDialog";
import type { GalleryState } from "../gallery/viewerLink";
import { type Conversation, running, useDeleteConversation, useUpdateConversation } from "./data";

/**
 * Results From This Chat, Rename… and Delete for conversations, from any ⋯ menu: `menu` renders one conversation's menu
 * and `dialogs` the dialogs they open. Neither applies while a reply runs.
 */
export function useChatActions() {
  const navigate = useNavigate();
  const open = useParams().id;
  const rename = useUpdateConversation(true);
  const remove = useDeleteConversation();
  const [renaming, setRenaming] = useState<Conversation>();
  const [deleting, setDeleting] = useState<Conversation>();
  const menu = (conversation: Conversation) => (
    <Menu position="bottom-end" width={menuWidth}>
      <PopupTooltip label="Actions">
        <Menu.Target>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`Actions for ${conversation.title}`}
          >
            <icons.more size={18} />
          </ActionIcon>
        </Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown>
        <Menu.Item
          leftSection={<icons.gallery size={16} />}
          onClick={() =>
            void navigate("/images", {
              state: { thread: { origin: "chat", ref: conversation.id } } satisfies GalleryState,
            })
          }
        >
          Results From This Chat
        </Menu.Item>
        <Menu.Item
          leftSection={<icons.rename size={16} />}
          disabled={running(conversation)}
          onClick={() => setRenaming(conversation)}
        >
          Rename…
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          color="red"
          leftSection={<icons.delete size={16} />}
          disabled={running(conversation)}
          onClick={() => setDeleting(conversation)}
        >
          Delete
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
  const dialogs = (
    <>
      <NameDialog
        key={renaming?.id ?? ""}
        opened={renaming !== undefined}
        title="Rename Chat"
        noun="chat"
        initial={renaming?.title ?? ""}
        pending={rename.isPending}
        error={rename.error?.message}
        taken={() => false}
        onSave={(title) =>
          renaming &&
          rename.mutate({ ...renaming, title }, { onSuccess: () => setRenaming(undefined) })
        }
        onClose={() => {
          setRenaming(undefined);
          rename.reset();
        }}
      />
      <ConfirmDialog
        opened={deleting !== undefined}
        title="Delete Chat"
        action="Delete"
        pending={remove.isPending}
        error={remove.error?.message}
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => {
              if (deleting.id === open) void navigate("/chat", { replace: true });
              setDeleting(undefined);
            },
          })
        }
        onClose={() => {
          setDeleting(undefined);
          remove.reset();
        }}
      >
        Delete “{deleting?.title}”?
      </ConfirmDialog>
    </>
  );
  return { menu, dialogs };
}
