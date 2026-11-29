import { ActionIcon, Menu, getDefaultZIndex } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { Card, CardKind } from "../../../../shared/characters";
import { menuWidth } from "../../theme";
import { type Action, ActionMenuItems } from "../../ui/ActionBar";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { itemAction, itemActionGroups } from "../gallery/itemActions";
import { charactersQuery, deleteCard, promptCardsQuery } from "./queries";
import { useCardRating } from "./useCardRating";

export function CardMenu({
  kind,
  card,
  onEdit,
  onDelete,
  withinPortal = true,
  extraActions = [],
}: {
  kind: CardKind;
  card: Pick<Card, "id" | "name" | "rating">;
  onEdit: () => void;
  onDelete: () => void;
  /** Off inside a popover, so choosing an item is not a press outside it. */
  withinPortal?: boolean;
  extraActions?: Action[];
}) {
  const ratings = useCardRating(kind, card);
  return (
    <Menu position="bottom-end" width={menuWidth} withinPortal={withinPortal}>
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
            [itemAction("edit", { onClick: onEdit }), ...extraActions],
            ...itemActionGroups([...ratings, itemAction("delete", { onClick: onDelete })]),
          ]}
        />
      </Menu.Dropdown>
    </Menu>
  );
}

export function useDeleteCardDialog(
  kind: CardKind,
  noun: string,
  onLayer: (open: boolean) => void,
) {
  const client = useQueryClient();
  const { queryKey } = kind === "characters" ? charactersQuery : promptCardsQuery(kind);
  const [deleting, setDeleting] = useState<Pick<Card, "id" | "name">>();
  const deletion = useMutation({
    meta: { inlineError: true },
    mutationFn: (id: string) => deleteCard(kind, id),
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });
  const close = () => {
    setDeleting(undefined);
    onLayer(false);
  };
  return {
    remove: (card: Pick<Card, "id" | "name">) => {
      deletion.reset();
      setDeleting(card);
      onLayer(true);
    },
    dialog: (
      <ConfirmDialog
        opened={deleting !== undefined}
        title={`Delete ${noun}`}
        action="Delete"
        pending={deletion.isPending}
        error={deletion.error?.message}
        zIndex={getDefaultZIndex("overlay")}
        onConfirm={() => deleting && deletion.mutate(deleting.id, { onSuccess: close })}
        onClose={close}
      >
        {`Delete ${deleting?.name}?${kind === "characters" ? " Its images stay in the gallery." : ""}`}
      </ConfirmDialog>
    ),
  };
}
