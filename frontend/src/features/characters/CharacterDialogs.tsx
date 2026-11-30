import { useState } from "react";

import { icons } from "../../ui/icons";
import { CardMenu, useDeleteCardDialog } from "./CardActions";
import { CharacterEditor, type CharacterStart } from "./CharacterEditor";
import { CharacterFaceCheck } from "./CharacterFaceCheck";
import { type CharacterCard, useMakeSheet } from "./queries";

/**
 * New, Edit and Delete Character, Make Sheet and Face Check for a list of cards: `edit`,
 * `faceCheck` and `remove` open their dialog, which `dialogs` renders. `onLayer` hears when one
 * opens or closes over a sheet. A sheet in the making shows on its card.
 */
export function useCharacterDialogs(onLayer: (open: boolean) => void = () => {}) {
  const [editing, setEditing] = useState<{ card?: CharacterCard; start?: CharacterStart }>();
  const [checking, setChecking] = useState<CharacterCard | null>(null);
  const deletion = useDeleteCardDialog("characters", "Character", onLayer);
  const making = useMakeSheet();
  const closeEditor = () => {
    setEditing(undefined);
    onLayer(false);
  };
  return {
    edit: (card?: CharacterCard, start?: CharacterStart) => {
      setEditing({ card, start });
      onLayer(true);
    },
    sheet: (card: CharacterCard) => making.mutate(card),
    faceCheck: (card: CharacterCard) => {
      setChecking(card);
      onLayer(true);
    },
    remove: deletion.remove,
    dialogs: (
      <>
        <CharacterEditor
          opened={editing !== undefined}
          character={editing?.card}
          start={editing?.start}
          onClose={closeEditor}
        />
        <CharacterFaceCheck
          card={checking}
          onClose={() => {
            setChecking(null);
            onLayer(false);
          }}
        />
        {deletion.dialog}
      </>
    ),
  };
}

/** A card's ⋯ menu: Edit Character, Make Sheet, Face Check, rating and Delete Character. */
export function CharacterMenu({
  card,
  onEdit,
  onSheet,
  onReference,
  onFaceCheck,
  onDelete,
  withinPortal,
}: {
  card: CharacterCard;
  onEdit: () => void;
  onSheet: () => void;
  onReference?: () => void;
  onFaceCheck: () => void;
  onDelete: () => void;
  withinPortal?: boolean;
}) {
  return (
    <CardMenu
      kind="characters"
      card={card}
      onEdit={onEdit}
      onDelete={onDelete}
      withinPortal={withinPortal}
      extraActions={[
        ...(onReference
          ? [
              {
                id: "character-reference",
                label: "Choose Reference…",
                icon: icons.reference,
                onClick: onReference,
              },
            ]
          : []),
        {
          id: "sheet",
          label: "Make Sheet",
          icon: icons.sheet,
          disabled: !card.references.length || card.sheet?.status === "making",
          onClick: onSheet,
        },
        {
          id: "face-check",
          label: "Face Check",
          icon: icons.character,
          onClick: onFaceCheck,
        },
      ]}
    />
  );
}
