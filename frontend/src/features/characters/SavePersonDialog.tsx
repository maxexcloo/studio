import { Alert, Button, Group, Image, Stack, Text, TextInput, Textarea } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { maxCardDescription, maxCardName, maxCharacterImages } from "../../../../shared/characters";
import { post } from "../../api";
import type { MediaItem } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { assistantQuery } from "../generation/PromptAssistant";
import { useSaveCharacter } from "./queries";

/**
 * Save Person: finished images (a result, or up to four selected) as a new person, the first its
 * primary. The assistant suggests a name and a one-line description as it opens; until they arrive
 * the fields wait, and without the assistant they start empty.
 */
export function SavePersonDialog({
  images,
  onClose,
  onSaved,
}: {
  images: Pick<MediaItem, "id" | "url" | "thumbnailUrl">[];
  onClose: () => void;
  onSaved?: () => void;
}) {
  const ids = images.slice(0, maxCharacterImages).map((image) => image.id);
  const assistant = useQuery(assistantQuery).data;
  const assisted = Boolean(assistant?.available && assistant.vision);
  const ideas = useQuery({
    queryKey: ["person-ideas", ...ids],
    queryFn: () => post<{ options: string[] }>("/api/assistant/cards/ideas", { assetIds: ids }),
    enabled: assisted,
    staleTime: Infinity,
    retry: false,
  });
  const described = useQuery({
    queryKey: ["person-description", ids[0]],
    queryFn: () =>
      post<{ description: string }>("/api/assistant/cards/describe", { assetId: ids[0] }),
    enabled: assisted,
    staleTime: Infinity,
    retry: false,
  });
  // What was typed wins over what the assistant suggests once it arrives.
  const [name, setName] = useState<string>();
  const [description, setDescription] = useState<string>();
  const shownName = name ?? ideas.data?.options[0] ?? "";
  const shownDescription = description ?? described.data?.description ?? "";
  const save = useSaveCharacter();
  const canSave = Boolean(shownName.trim()) && !save.isPending;
  const [cover] = images;
  return (
    <PhoneModal
      title="Save Person"
      id="save-person"
      opened
      onClose={closeWhenTop("save-person", onClose)}
    >
      <Stack
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave) return;
          save.mutate(
            {
              name: shownName.trim(),
              description: shownDescription.trim(),
              referenceIds: ids,
            },
            {
              onSuccess: () => {
                onSaved?.();
                onClose();
              },
            },
          );
        }}
      >
        <Group wrap="nowrap" align="center">
          {cover && (
            <Image
              src={cover.thumbnailUrl || cover.url}
              alt=""
              h={56}
              w={56}
              radius="xl"
              fit="cover"
              style={{ flexShrink: 0, objectPosition: "top" }}
              fallbackSrc=""
            />
          )}
          <Text size="sm" c="dimmed">
            Studio keeps this face and their lasting looks. Name them with @ in any prompt or chat.
          </Text>
        </Group>
        <TextInput
          label="Name"
          required
          data-autofocus
          maxLength={maxCardName}
          disabled={name === undefined && ideas.isFetching}
          value={shownName}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <Textarea
          label="Visual Description"
          autosize
          minRows={2}
          maxLength={maxCardDescription}
          disabled={description === undefined && described.isFetching}
          value={shownDescription}
          onChange={(event) => setDescription(event.currentTarget.value)}
        />
        {save.error && <Alert color="red">{save.error.message}</Alert>}
        <DialogFooter onCancel={onClose}>
          <Button type="submit" disabled={!canSave}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
