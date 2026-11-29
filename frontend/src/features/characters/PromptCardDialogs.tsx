import { Alert, Button } from "@mantine/core";
import { useState } from "react";

import { cardKinds } from "../../../../shared/characters";
import type { ReferenceAsset } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { useDeleteCardDialog } from "./CardActions";
import { CardDialog, CardFields, CardForm, useReferenceAction } from "./CardImages";
import { type PromptCard, type PromptCardKind, useSavePromptCard } from "./queries";
import type { CardNamed } from "./useCardFrom";

/** Each kind's words: its name in titles, and what its description should hold. */
export const promptCardText = {
  outfits: {
    noun: "Outfit",
    hint: "Clothes and footwear. Without footwear, the image's shoes or bare feet carry over.",
    placeholder: "A yellow raincoat, dark jeans and black rubber boots",
  },
  scenes: {
    noun: "Scene",
    hint: "Place, light and time. Replaces a character image's own background.",
    placeholder: "A rainy city street at night under neon signs",
  },
} as const;

/**
 * New, Edit and Delete for outfit or scene cards: `edit` and `remove` open their dialog, which
 * `dialogs` renders; a new card may start with `references` and what a chat `named` it. `onLayer` hears when one opens or closes over a sheet.
 */
export function usePromptCardDialogs(
  kind: PromptCardKind,
  onLayer: (open: boolean) => void = () => {},
) {
  const { noun } = promptCardText[kind];
  const [editing, setEditing] = useState<{
    card?: PromptCard;
    references?: ReferenceAsset[];
    named?: CardNamed;
  }>();
  const deletion = useDeleteCardDialog(kind, noun, onLayer);
  const closeEditor = () => {
    setEditing(undefined);
    onLayer(false);
  };
  return {
    edit: (card?: PromptCard, references?: ReferenceAsset[], named?: CardNamed) => {
      setEditing({ card, references, named });
      onLayer(true);
    },
    remove: deletion.remove,
    dialogs: (
      <>
        <CardDialog
          opened={editing !== undefined}
          onClose={closeEditor}
          title={`${editing?.card ? "Edit" : "New"} ${noun}`}
        >
          {editing && (
            <PromptCardForm
              key={editing.card?.id || "new"}
              kind={kind}
              card={editing.card}
              references={editing.references}
              named={editing.named}
              onClose={closeEditor}
            />
          )}
        </CardDialog>
        {deletion.dialog}
      </>
    ),
  };
}

function PromptCardForm({
  kind,
  card,
  references,
  named,
  onClose,
}: {
  kind: PromptCardKind;
  card?: PromptCard;
  references?: ReferenceAsset[];
  named?: CardNamed;
  onClose: () => void;
}) {
  const { hint, placeholder } = promptCardText[kind];
  const [name, setName] = useState(card?.name || named?.name || "");
  const [description, setDescription] = useState(card?.description || named?.description || "");
  const [images, setImages] = useState<ReferenceAsset[]>(card?.references || references || []);
  const save = useSavePromptCard(kind, card?.id);
  const fields = () => ({
    name: name.trim(),
    description: description.trim(),
    referenceIds: images.map((asset) => asset.id),
  });
  const generate = useReferenceAction(kind, card?.id, fields, onClose);
  const error = save.error || generate.error;
  return (
    <CardForm onSubmit={() => save.mutate(fields(), { onSuccess: onClose })}>
      <CardFields
        kind={kind}
        name={name}
        onName={setName}
        description={description}
        onDescription={setDescription}
        hint={hint}
        placeholder={placeholder}
        max={cardKinds[kind].images.max}
        note="Optional, to recognise it by."
        images={images}
        onImages={setImages}
      />
      {error && <Alert color="red">{error.message}</Alert>}
      <DialogFooter pending={save.isPending} onCancel={onClose} leading={generate.button()}>
        <Button
          type="submit"
          loading={save.isPending}
          disabled={!name.trim() || !description.trim()}
        >
          {card ? "Save" : "Create"}
        </Button>
      </DialogFooter>
    </CardForm>
  );
}
