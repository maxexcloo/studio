import { Alert, Button, Group, Input, Select, Stack, TextInput } from "@mantine/core";
import { useState } from "react";

import {
  type SceneAngle,
  cardKinds,
  maxCardDescription,
  maxCardName,
  maxSceneAngles,
  maxSceneCamera,
} from "../../../../shared/characters";
import type { ReferenceAsset } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { TextBox } from "../../ui/TextBox";
import { useDeleteCardDialog } from "./CardActions";
import { CardDialog, CardFields, CardForm } from "./CardImages";
import { type PromptCard, type PromptCardKind, useSavePromptCard } from "./queries";
import type { CardNamed } from "./useCardFrom";

/** Each kind's words: its name in titles, and what its description should hold. */
export const promptCardText = {
  outfits: {
    noun: "Outfit",
    hint: "Describe the clothing and footwear to reuse.",
    placeholder: "A yellow raincoat, dark jeans and black rubber boots",
  },
  scenes: {
    noun: "Scene",
    hint: "Describe the location, lighting and time of day to reuse.",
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
  const [layout, setLayout] = useState(card?.layout || "");
  const [angles, setAngles] = useState<SceneAngle[]>(card?.angles || []);
  const save = useSavePromptCard(kind, card?.id);
  const fields = () => ({
    name: name.trim(),
    description: description.trim(),
    referenceIds: images.map((asset) => asset.id),
    ...(kind === "scenes"
      ? {
          layout: layout.trim(),
          angles: angles.map(({ referenceId, ...angle }) => ({
            ...angle,
            ...(images.some((asset) => asset.id === referenceId) ? { referenceId } : {}),
          })),
        }
      : {}),
  });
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
        note={
          kind === "scenes"
            ? "Optional. A camera angle can show one."
            : "Optional. Helps you recognise the card."
        }
        images={images}
        onImages={setImages}
      />
      {kind === "scenes" && (
        <>
          <TextBox
            label="Layout"
            description="Where things stand, in words that hold from any camera position."
            placeholder="Counter along the back wall, arched windows on the left, booths on the right"
            autosize
            minRows={2}
            maxLength={maxCardDescription}
            value={layout}
            onChange={setLayout}
          />
          <SceneAngles angles={angles} images={images} onChange={setAngles} />
        </>
      )}
      {save.error && <Alert color="red">{save.error.message}</Alert>}
      <DialogFooter pending={save.isPending} onCancel={onClose}>
        <Button
          type="submit"
          loading={save.isPending}
          disabled={
            !name.trim() ||
            !description.trim() ||
            angles.some((angle) => !angle.name.trim() || !angle.camera.trim())
          }
        >
          {card ? "Save" : "Create"}
        </Button>
      </DialogFooter>
    </CardForm>
  );
}

/**
 * A scene's approved camera angles: a shot that names one takes its camera and image, and any other
 * camera is a new viewpoint drawn from the layout.
 */
function SceneAngles({
  angles,
  images,
  onChange,
}: {
  angles: SceneAngle[];
  images: ReferenceAsset[];
  onChange: (angles: SceneAngle[]) => void;
}) {
  const change = (index: number, patch: Partial<SceneAngle>) =>
    onChange(angles.map((angle, at) => (at === index ? { ...angle, ...patch } : angle)));
  return (
    <Input.Wrapper
      component="section"
      aria-label="Camera Angles"
      label="Camera Angles"
      labelElement="div"
      description="Approved viewpoints a shot can name."
    >
      <Stack gap="xs" mt={6} align="flex-start">
        {angles.map((angle, index) => (
          <Group key={index} gap="xs" align="flex-end" wrap="nowrap" w="100%">
            <TextInput
              label="Name"
              maxLength={maxCardName}
              value={angle.name}
              onChange={(event) => change(index, { name: event.currentTarget.value })}
              w="30%"
            />
            <TextInput
              label="Camera"
              placeholder="From the doorway, looking towards the counter"
              maxLength={maxSceneCamera}
              value={angle.camera}
              onChange={(event) => change(index, { camera: event.currentTarget.value })}
              flex={1}
            />
            {images.length > 0 && (
              <Select
                label="Image"
                placeholder="None"
                clearable
                data={images.map((asset, at) => ({ value: asset.id, label: `Image ${at + 1}` }))}
                value={
                  images.some((asset) => asset.id === angle.referenceId) ? angle.referenceId : null
                }
                onChange={(value) => change(index, { referenceId: value || undefined })}
                w={110}
              />
            )}
            <Button
              variant="subtle"
              aria-label={`Remove ${angle.name || `Angle ${index + 1}`}`}
              onClick={() => onChange(angles.filter((_, at) => at !== index))}
            >
              Remove
            </Button>
          </Group>
        ))}
        {angles.length < maxSceneAngles && (
          <Button
            variant="default"
            leftSection={<icons.add size={16} />}
            onClick={() => onChange([...angles, { name: "", camera: "" }])}
          >
            Add Angle
          </Button>
        )}
      </Stack>
    </Input.Wrapper>
  );
}
