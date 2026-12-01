import { Alert, Button, Group, Input, Loader, Paper, Select, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";

import {
  type Character,
  activeCharacterViewCandidates,
  characterViewLabels,
  characterViews,
  maxCharacterImages,
  reservedCharacterViews,
  sheetRoles,
} from "../../../../shared/characters";
import { titleCase } from "../../../../shared/titles";
import type { ReferenceAsset } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { chipProps } from "../generation/chip";
import { characterReferenceLabel } from "../generation/references";
import { CardDialog, CardFields, CardForm, CardThumbnails, useReferenceAction } from "./CardImages";
import { type CharacterCard, charactersQuery, useMakeSheet, useSaveCharacter } from "./queries";

/** What a new card starts from, such as Use as Character's image and what its chat called it. */
export interface CharacterStart {
  references: ReferenceAsset[];
  name?: string;
  description?: string;
}

/**
 * New Character and Edit Character: a name, a short description and 1–4 images, chosen from the
 * gallery or uploaded, the first leading. A saved card also makes its sheet.
 */
export function CharacterEditor({
  opened,
  character,
  start,
  onClose,
}: {
  opened: boolean;
  character?: CharacterCard;
  start?: CharacterStart;
  onClose: () => void;
}) {
  return (
    <CardDialog
      opened={opened}
      onClose={onClose}
      title={character ? "Edit Character" : "New Character"}
    >
      {opened && (
        <CharacterForm
          key={character?.id || "new"}
          character={character}
          start={start}
          onClose={onClose}
        />
      )}
    </CardDialog>
  );
}

function CharacterForm({
  character,
  start,
  onClose,
}: {
  character?: CharacterCard;
  start?: CharacterStart;
  onClose: () => void;
}) {
  const [name, setName] = useState(character?.name || start?.name || "");
  const [description, setDescription] = useState(
    character?.description || start?.description || "",
  );
  const [referenceChanges, setImages] = useState<ReferenceAsset[]>();
  const characters = useQuery({ ...charactersQuery, enabled: Boolean(character) });
  const current = characters.data?.find((card) => card.id === character?.id) || character;
  const [viewChanges, setViews] = useState<NonNullable<Character["views"]>>();
  const images = referenceChanges ?? current?.references ?? start?.references ?? [];
  const views =
    viewChanges ??
    Object.fromEntries(
      Object.entries(current?.views || {}).filter(([, id]) =>
        images.some((image) => image.id === id),
      ),
    );
  const save = useSaveCharacter(character?.id);
  const making = useMakeSheet();
  const sheet = current?.sheet;
  const descriptionFields = () => ({ name: name.trim(), description: description.trim() });
  const fields = () => ({
    ...descriptionFields(),
    referenceIds: images.map((asset) => asset.id),
    views,
  });
  const generate = useReferenceAction("characters", character?.id, fields, onClose);
  const error = save.error || generate.error;
  const pending = activeCharacterViewCandidates(current, views);
  const full = images.length + reservedCharacterViews(views, pending) >= maxCharacterImages;
  const canSave =
    !save.isPending &&
    name.trim() &&
    (images.length || current?.portrait || current?.candidates || Object.keys(pending).length);
  return (
    <CardForm
      onSubmit={() => {
        if (!canSave) return;
        // Keep a portrait or reference that arrived since the last read unless the form edited it.
        const payload =
          character && !referenceChanges && !viewChanges ? descriptionFields() : fields();
        save.mutate(payload, { onSuccess: onClose });
      }}
    >
      <CardFields
        kind="characters"
        name={name}
        onName={setName}
        description={description}
        onDescription={setDescription}
        hint="Describe lasting features such as build, hair and skin."
        placeholder="Red hair, freckles, scar over left eye"
        max={maxCharacterImages}
        note="The primary reference is picked first."
        images={images}
        onImages={(images) => {
          setImages(images);
          setViews(
            Object.fromEntries(
              Object.entries(views).filter(([, id]) => images.some((image) => image.id === id)),
            ),
          );
        }}
      />
      <Input.Wrapper
        component="section"
        aria-label="Approved Views"
        label="Approved Views"
        labelElement="div"
        description="Choose an image to approve on save, or pick a winner from generated candidates."
      >
        <Stack gap="xs" mt={6}>
          {characterViews.map((view) => {
            const label = characterViewLabels[view];
            const approved = images.find((image) => image.id === views[view]);
            const comparison = pending[view];
            const options = images
              .map((image, index) => ({ value: image.id, label: characterReferenceLabel(index) }))
              .filter(
                ({ value }) => value === approved?.id || !Object.values(views).includes(value),
              );
            return (
              <Group key={view} gap="xs" align="flex-end">
                {approved && (
                  <CardThumbnails
                    label={label}
                    images={[
                      {
                        key: approved.id,
                        src: approved.url || approved.thumbnailUrl,
                        thumbnailUrl: approved.thumbnailUrl,
                        alt: label,
                      },
                    ]}
                  />
                )}
                <Select
                  flex={1}
                  miw={110}
                  label={label}
                  placeholder="No Approved Image"
                  disabled={!options.length}
                  data={options}
                  value={approved?.id || null}
                  clearable
                  comboboxProps={{ withinPortal: false }}
                  onChange={(id) => {
                    const next = { ...views };
                    if (id) next[view] = id;
                    else delete next[view];
                    setViews(next);
                  }}
                />
                {generate.button(view, full && !approved && !pending[view])}
                {comparison && (
                  <Button
                    component={Link}
                    to={`/compare/${encodeURIComponent(comparison)}`}
                    variant="subtle"
                    aria-label={`Review ${label} Candidates`}
                  >
                    Review
                  </Button>
                )}
              </Group>
            );
          })}
        </Stack>
      </Input.Wrapper>
      {current && (
        <EditorSection
          label="Sheet"
          description="Face, front, side and back views, each sent in place of the first image when a prompt names that view."
          empty="No sheet yet."
          action={
            <Button
              {...chipProps}
              leftSection={<icons.sheet size={15} />}
              loading={making.isPending}
              disabled={!current.references.length || sheet?.status === "making"}
              onClick={() => making.mutate(current)}
            >
              {sheet ? "Make Sheet Again" : "Make Sheet"}
            </Button>
          }
        >
          {sheet?.status === "making" ? (
            <Group gap="xs" role="status">
              <Loader size={14} />
              <Text size="sm" c="dimmed">
                Making Sheet…
              </Text>
            </Group>
          ) : sheet?.status === "failed" ? (
            <Text size="sm" c="red">
              {`Sheet Failed${sheet.error ? `: ${sheet.error}` : ""}`}
            </Text>
          ) : (
            sheetViews(current).length > 0 && (
              <CardThumbnails
                label={`${current.name}'s Sheet`}
                images={sheetViews(current)}
                views
              />
            )
          )}
        </EditorSection>
      )}
      {error && <Alert color="red">{error.message}</Alert>}
      <DialogFooter
        pending={save.isPending}
        onCancel={onClose}
        leading={generate.button(undefined, full)}
      >
        <Button type="submit" loading={save.isPending} disabled={!canSave}>
          {character ? "Save" : "Create"}
        </Button>
      </DialogFooter>
    </CardForm>
  );
}

// The panels a card shows as its views; any other a sheet holds stays off it.
const viewRoles: string[] = sheetRoles.filter((role) => role !== "sheet");

/** A card's sheet views (Face, Front, Side and Back) to show, without the whole sheet. */
export const sheetViews = (card: CharacterCard) =>
  (card.sheet?.panels || [])
    .filter((panel) => viewRoles.includes(panel.role))
    .map((panel) => ({
      key: panel.id,
      src: panel.url || panel.thumbnailUrl,
      thumbnailUrl: panel.thumbnailUrl,
      alt: `${card.name} ${titleCase(panel.role)}`,
    }));

/** A part of the editor under its label: its content then its action, or, empty, both framed. */
function EditorSection({
  label,
  description,
  empty,
  action,
  children,
}: {
  label: string;
  description: string;
  empty: string;
  action: ReactNode;
  children: ReactNode;
}) {
  return (
    <Input.Wrapper
      size="md"
      component="section"
      aria-label={label}
      label={label}
      labelElement="div"
      description={description}
    >
      {children ? (
        <Stack gap="xs" mt={6} align="flex-start">
          {children}
          {action}
        </Stack>
      ) : (
        <Paper withBorder radius="md" py="md" mt={6}>
          <EmptyState fill action={action}>
            {empty}
          </EmptyState>
        </Paper>
      )}
    </Input.Wrapper>
  );
}
