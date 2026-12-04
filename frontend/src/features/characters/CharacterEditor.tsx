import { Alert, Button, Stack, TextInput } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { maxCardDescription, maxCardName, maxCharacterImages } from "../../../../shared/characters";
import type { ReferenceAsset } from "../../../../shared/media";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { StackedPhoneModal } from "../../ui/StackedPhoneModal";
import { TextBox } from "../../ui/TextBox";
import { assistantQuery } from "../generation/PromptAssistant";
import { CardIdeas } from "./CardIdeas";
import { CardImages } from "./CardImages";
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
    <StackedPhoneModal
      opened={opened}
      onClose={onClose}
      title={character ? "Edit Person" : "New Person"}
    >
      {opened && (
        <CharacterForm key={character?.id || "new"} character={character} onClose={onClose} />
      )}
    </StackedPhoneModal>
  );
}

function CharacterForm({ character, onClose }: { character?: CharacterCard; onClose: () => void }) {
  const [name, setName] = useState(character?.name || "");
  const [description, setDescription] = useState(character?.description || "");
  const [images, setImages] = useState<ReferenceAsset[]>(character?.references ?? []);
  const { data } = useQuery(assistantQuery);
  const save = useSaveCharacter(character?.id);
  const canSave = !save.isPending && name.trim() && images.length;
  return (
    <Stack
      component="form"
      flex={1}
      mih={0}
      onSubmit={(event) => {
        event.preventDefault();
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
      <TextInput
        label="Name"
        required
        maxLength={maxCardName}
        data-autofocus
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        rightSection={
          data?.available &&
          data.vision &&
          images.length > 0 && <CardIdeas images={images} value={name} onChange={setName} />
        }
        rightSectionWidth="auto"
        rightSectionPointerEvents="all"
      />
      <TextBox
        label="Visual Description"
        description="Describe lasting features such as build, hair and skin."
        placeholder="Red hair, freckles, scar over left eye"
        autosize
        minRows={2}
        maxLength={maxCardDescription}
        value={description}
        onChange={setDescription}
      />
      <CardImages max={maxCharacterImages} value={images} onChange={setImages} />
      {save.error && <Alert color="red">{save.error.message}</Alert>}
      <DialogFooter pending={save.isPending} onCancel={onClose}>
        <Button type="submit" loading={save.isPending} disabled={!canSave}>
          {character ? "Save" : "Create"}
        </Button>
      </DialogFooter>
    </Stack>
  );
}
