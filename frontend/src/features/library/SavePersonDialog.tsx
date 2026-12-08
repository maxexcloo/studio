import { Alert, Button, Group, Image, Stack, Text, TextInput } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { useAccess } from "../generation/composer/access";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { autoId, useSaveEntry } from "./entries";
import { personIdeasQuery } from "./NameIdeas";
import { maxImages } from "./PersonImages";

/**
 * Save Person: gallery images (a result, or a selection) as a new person, the first their cover.
 * The vision assistant's first name idea fills Name, and its reading of the cover the Visual
 * Description, as the dialog opens; what is typed wins.
 */
export function SavePersonDialog({
  images,
  onClose,
  onSaved,
}: {
  images: number[];
  onClose: () => void;
  onSaved?: () => void;
}) {
  const dialog = useId();
  const ids = images.slice(0, maxImages);
  const { assistant } = useAccess();
  const ideas = useQuery({ ...personIdeasQuery(ids), enabled: assistant, retry: false });
  const looks = useQuery({
    enabled: assistant,
    queryFn: () =>
      api.request("POST /api/plugins/library/people/describe", { body: { mediaId: ids[0]! } }),
    queryKey: ["plugin", "library", "person-looks", ids[0]],
    retry: false,
    staleTime: Infinity,
  });
  const [name, setName] = useState<string>();
  const [description, setDescription] = useState<string>();
  const shownName = name ?? ideas.data?.options?.[0] ?? "";
  const shownDescription = description ?? looks.data?.description ?? "";
  const save = useSaveEntry();
  const canSave = Boolean(shownName.trim()) && !save.isPending;
  return (
    <PhoneModal id={dialog} opened title="Save Person" onClose={closeWhenTop(dialog, onClose)}>
      <Stack
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave) return;
          const named = shownName.trim();
          save.mutate(
            {
              data: { referenceIds: ids },
              description: shownDescription.trim(),
              id: autoId(named),
              kind: "people",
              name: named,
              uncensored: false,
              version: 0,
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
        <Group wrap="nowrap">
          <Image
            src={mediaThumb(ids[0]!)}
            alt=""
            w={56}
            h={56}
            radius="xl"
            fit="cover"
            style={{ flexShrink: 0, objectPosition: "top" }}
          />
          <Text size="sm" c="dimmed">
            Studio keeps this face and their lasting looks. Name them with @ in any prompt or chat.
          </Text>
        </Group>
        <TextInput
          label="Name"
          required
          data-autofocus
          disabled={name === undefined && ideas.isFetching}
          value={shownName}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <TextBox
          label="Visual Description"
          fill
          autosize
          minRows={2}
          disabled={description === undefined && looks.isFetching}
          value={shownDescription}
          onChange={setDescription}
        />
        {save.error && <Alert color="red">{save.error.message}</Alert>}
        <DialogFooter onCancel={onClose} pending={save.isPending}>
          <Button type="submit" disabled={!canSave}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
