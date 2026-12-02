import { Alert, Button } from "@mantine/core";
import { useState } from "react";

import { maxCharacterImages } from "../../../../shared/characters";
import type { ReferenceAsset } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { CardDialog, CardFields, CardForm } from "./CardImages";
import { type CharacterCard, useSaveCharacter } from "./queries";

/**
 * New Person and Edit Person: a name, a short description and 1–4 images, chosen from the gallery
 * or uploaded, the first leading.
 */
export function CharacterEditor({
  opened,
  character,
  onClose,
}: {
  opened: boolean;
  character?: CharacterCard;
  onClose: () => void;
}) {
  return (
    <CardDialog opened={opened} onClose={onClose} title={character ? "Edit Person" : "New Person"}>
      {opened && (
        <CharacterForm key={character?.id || "new"} character={character} onClose={onClose} />
      )}
    </CardDialog>
  );
}

function CharacterForm({ character, onClose }: { character?: CharacterCard; onClose: () => void }) {
  const [name, setName] = useState(character?.name || "");
  const [description, setDescription] = useState(character?.description || "");
  const [images, setImages] = useState<ReferenceAsset[]>(character?.references ?? []);
  const save = useSaveCharacter(character?.id);
  const canSave = !save.isPending && name.trim() && images.length;
  return (
    <CardForm
      onSubmit={() => {
        if (!canSave) return;
        save.mutate(
          {
            name: name.trim(),
            description: description.trim(),
            referenceIds: images.map((asset) => asset.id),
          },
          { onSuccess: onClose },
        );
      }}
    >
      <CardFields
        name={name}
        onName={setName}
        description={description}
        onDescription={setDescription}
        max={maxCharacterImages}
        images={images}
        onImages={setImages}
      />
      {save.error && <Alert color="red">{save.error.message}</Alert>}
      <DialogFooter pending={save.isPending} onCancel={onClose}>
        <Button type="submit" loading={save.isPending} disabled={!canSave}>
          {character ? "Save" : "Create"}
        </Button>
      </DialogFooter>
    </CardForm>
  );
}
