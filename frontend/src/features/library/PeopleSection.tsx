import {
  ActionIcon,
  Alert,
  AspectRatio,
  Box,
  Card,
  Group,
  Image,
  Menu,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { type ReactNode, useState } from "react";

import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { useListFilters } from "../../ui/useListFilters";
import { pictureItem, useMediaPreview } from "../gallery/MediaPreview";
import { useAccess } from "../generation/composer/access";
import { mediaFile, mediaThumb } from "../generation/composer/referenceMedia";
import { PickerGrid } from "../generation/PickerGrid";
import {
  type Data,
  type LibraryEntry,
  dataOf,
  personImages,
  useAllEntries,
  wordsOf,
} from "./entries";
import { NameIdeas } from "./NameIdeas";
import { PersonImages } from "./PersonImages";
import type { FieldsProps, KindSpec } from "./RecordEditor";
import { useInComposer } from "./useInComposer";
import { useRecords } from "./useRecords";

function PersonFields({ data, onChange }: FieldsProps) {
  return (
    <PersonImages
      ids={personImages(data)}
      onChange={(ids) => onChange({ ...data, referenceIds: ids })}
    />
  );
}

/** Suggest Name once the person has an image and the account has the vision assistant. */
function PersonName({
  data,
  ...props
}: {
  data: Data;
  name: string;
  onName: (name: string) => void;
}) {
  const { assistant } = useAccess();
  const images = personImages(data);
  return assistant && images.length > 0 ? <NameIdeas images={images} {...props} /> : null;
}

const spec: KindSpec = {
  Fields: PersonFields,
  NameTools: PersonName,
  autoId: true,
  description: "Visual Description",
  initial: { referenceIds: [] },
  kind: "people",
  noun: "Person",
};

/** Library › People: the account's people, last saved first, as cards with their ⋯ menu. */
export function PeopleSection({ heading }: { heading: ReactNode }) {
  const people = useAllEntries("people");
  const newest = [...people.items].sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  const [query, setQuery] = useState("");
  const inComposer = useInComposer();
  const records = useRecords(spec, {
    canEdit: true,
    details: false,
    duplicate: false,
    ids: people.items.map(({ id }) => id),
  });
  const { rows, toolbar } = useListFilters(newest, {
    Images: (person) => (personImages(dataOf(person)).length ? "With Images" : "Without Images"),
  });
  const words = query.trim().toLocaleLowerCase();
  const cards = rows.filter(
    (person) =>
      !words || `${person.name} ${person.description}`.toLocaleLowerCase().includes(words),
  );
  return (
    <>
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="People"
          query={query}
          onQueryChange={setQuery}
          {...toolbar}
          actions={
            <ToolbarAction label="New Person" icon={icons.add} onClick={() => records.create()} />
          }
        />
      </SectionHeader>
      {people.error ? (
        <Alert color="red">{people.error.message}</Alert>
      ) : people.isPending ? (
        <LoadingState fill label="Loading People" />
      ) : !cards.length ? (
        <EmptyState>{people.items.length && words ? "No matches." : "No people."}</EmptyState>
      ) : (
        <PickerGrid
          label="People"
          style={{
            gridTemplateColumns:
              "repeat(auto-fill, minmax(min(100%, max(9rem, calc((100% - 3 * var(--mantine-spacing-xs)) / 4))), 1fr))",
          }}
        >
          {cards.map((person) => (
            <PersonCard
              key={person.id}
              person={person}
              menu={records.menu(
                { entry: person, saved: true },
                undefined,
                inComposer.person(person.name),
              )}
            />
          ))}
        </PickerGrid>
      )}
      {records.dialogs}
    </>
  );
}

/**
 * A person's card: the first image as its cover, opening every image full size, its ⋯ menu over
 * the corner, then the name and description. A card without images shows its ⋯ beside the name.
 */
function PersonCard({ person, menu }: { person: LibraryEntry; menu: ReactNode }) {
  const preview = useMediaPreview();
  const images = personImages(dataOf(person));
  const [cover] = images;
  // Images earlier Studio kept that its import couldn't find.
  const missing = wordsOf(dataOf(person).legacyReferenceIds).length;
  const actions = (
    <Menu position="bottom-end">
      <PopupTooltip label="Actions">
        <Menu.Target>
          <ActionIcon variant="default" aria-label={`Actions for ${person.name}`}>
            <icons.more size={16} />
          </ActionIcon>
        </Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown>{menu}</Menu.Dropdown>
    </Menu>
  );
  return (
    <Card withBorder padding="sm" role="listitem" aria-label={person.name}>
      {cover !== undefined && (
        <Card.Section pos="relative">
          <AspectRatio ratio={1}>
            <UnstyledButton
              aria-label={`Preview ${person.name}`}
              onClick={() =>
                preview.open(
                  images.map((id, index) =>
                    pictureItem({
                      id: String(id),
                      name: `${person.name} ${index + 1}`,
                      thumbnailUrl: mediaThumb(id),
                      url: mediaFile(id),
                    }),
                  ),
                )
              }
            >
              <Image
                src={mediaThumb(cover)}
                alt={person.name}
                h="100%"
                fit="cover"
                style={{ objectPosition: "top" }}
              />
            </UnstyledButton>
          </AspectRatio>
          <Box pos="absolute" top={8} right={8}>
            {actions}
          </Box>
        </Card.Section>
      )}
      <Stack gap={4} mt={cover !== undefined ? "sm" : 0}>
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Text size="sm" fw={500}>
            {person.name}
          </Text>
          {cover === undefined && actions}
        </Group>
        {person.description && (
          <Text size="sm" c="dimmed" lineClamp={1}>
            {person.description}
          </Text>
        )}
        {missing > 0 && (
          <Text size="xs" c="dimmed">
            {plural(missing, "image")} not found in the gallery
          </Text>
        )}
      </Stack>
      {preview.element}
    </Card>
  );
}
