import { ActionIcon, Menu, getDefaultZIndex } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { menuWidth } from "../../theme";
import { ActionMenuItems } from "../../ui/ActionBar";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { itemAction, itemActionGroups } from "../gallery/itemActions";
import { CharacterEditor } from "./CharacterEditor";
import { type CharacterCard, charactersQuery, deleteCharacter } from "./queries";

/**
 * New, Edit and Delete for a list of characters: `edit` and `remove` open their dialog, which
 * `dialogs` renders.
 */
export function useCharacterDialogs() {
  const client = useQueryClient();
  const [editing, setEditing] = useState<{ card?: CharacterCard }>();
  const [deleting, setDeleting] = useState<CharacterCard>();
  const deletion = useMutation({
    meta: { inlineError: true },
    mutationFn: deleteCharacter,
    onSuccess: () => client.invalidateQueries({ queryKey: charactersQuery.queryKey }),
  });
  const closeDeletion = () => setDeleting(undefined);
  return {
    edit: (card?: CharacterCard) => setEditing({ card }),
    remove: (card: CharacterCard) => {
      deletion.reset();
      setDeleting(card);
    },
    dialogs: (
      <>
        <CharacterEditor
          opened={editing !== undefined}
          character={editing?.card}
          onClose={() => setEditing(undefined)}
        />
        <ConfirmDialog
          opened={deleting !== undefined}
          title="Delete Person"
          action="Delete"
          pending={deletion.isPending}
          error={deletion.error?.message}
          zIndex={getDefaultZIndex("overlay")}
          onConfirm={() => deleting && deletion.mutate(deleting.id, { onSuccess: closeDeletion })}
          onClose={closeDeletion}
        >
          {`Delete ${deleting?.name}? Their images stay in the gallery.`}
        </ConfirmDialog>
      </>
    ),
  };
}

/** A character's ⋯ menu: Edit and Delete. */
export function CharacterMenu({
  card,
  onEdit,
  onDelete,
}: {
  card: CharacterCard;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <Menu position="bottom-end" width={menuWidth}>
      <PopupTooltip label="Actions">
        <Menu.Target>
          <ActionIcon variant="default" aria-label={`Actions for ${card.name}`}>
            <icons.more size={14} />
          </ActionIcon>
        </Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown>
        <ActionMenuItems
          groups={[
            [itemAction("edit", { onClick: onEdit })],
            ...itemActionGroups([itemAction("delete", { onClick: onDelete })]),
          ]}
        />
      </Menu.Dropdown>
    </Menu>
  );
}
