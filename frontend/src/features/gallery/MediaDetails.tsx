import { Anchor, Badge, Button, Group, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { queries } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { CopyDetail, DetailSection, DetailTable, DetailText } from "../../ui/DetailSection";
import { ComparisonLink } from "../compare/ComparisonLink";
import { useAccess } from "../generation/composer/access";
import { useProfiles } from "../generation/composer/models";
import { dataOf, personImages, useAllEntries } from "../library/entries";
import { useFacetNames } from "./facetNames";
import { Caption, LineageFlow, PartLabel, ReferenceLink } from "./MediaDetailsParts";
import {
  changesFrom,
  lorasOf,
  modelLabel,
  modelName,
  outputRows,
  paramsOf,
  referencesOf,
  settingRows,
  timingRows,
} from "./MediaDetailsRows";
import { OriginRow } from "./OriginChip";
import { useShownId } from "./upscale";
import { galleryPath, type GalleryState } from "./viewerLink";
import { mediaKind } from "./ViewerPicture";

/** Title & Notes with Edit, which opens its dialog. */
function TitleNotes({ item, edit }: { item: StoreMedia; edit?: () => void }) {
  if (!item.title && !item.notes && !edit) return null;
  return (
    <DetailSection
      title="Title & Notes"
      action={
        edit && (
          <Button variant="subtle" size="compact-xs" aria-label="Edit Title & Notes" onClick={edit}>
            Edit
          </Button>
        )
      }
    >
      {[
        ["Title", item.title],
        ["Notes", item.notes],
      ].map(
        ([label, text]) =>
          text && (
            <Stack key={label} gap={2}>
              <Group justify="space-between" wrap="nowrap">
                <PartLabel>{label}</PartLabel>
                <CopyDetail title={label} text={text} />
              </Group>
              <DetailText>{text}</DetailText>
            </Stack>
          ),
      )}
    </DetailSection>
  );
}

/** The saved people whose images a run took, each with the places of those images in their list. */
function ReferencedPeople({ ids }: { ids: number[] }) {
  const { items } = useAllEntries("people", useAccess().characters);
  const lines = items.flatMap((person) => {
    const places = personImages(dataOf(person)).flatMap((id, index) =>
      ids.includes(id) ? [index ? `Image ${index + 1}` : "Cover"] : [],
    );
    return places.length ? [`${person.name}: ${places.join(", ")}`] : [];
  });
  if (!lines.length) return null;
  return (
    <Stack gap={2}>
      <PartLabel>People</PartLabel>
      {lines.map((line) => (
        <DetailText key={line}>{line}</DetailText>
      ))}
    </Stack>
  );
}

/**
 * Details › Title & Notes, Caption, Origin, Model, LoRAs, Prompt, Negative Prompt, References,
 * Settings, Output and Timing for one result. `open` shows a related result in the viewer.
 */
export function MediaDetails({
  item,
  open,
  editNotes,
}: {
  item: StoreMedia;
  open?: (item: StoreMedia) => void;
  editNotes?: () => void;
}) {
  const { profiles } = useProfiles();
  const { admin } = useAccess();
  const versions = useQuery(queries.versions(item.id)).data ?? [];
  const derived = useQuery(queries.derived(item.id)).data ?? [];
  const detail = { ...item, ...useQuery(queries.detail(item.id)).data };
  // Output describes the file shown: the upscale while Show Upscale is on.
  const shownId = useShownId(item);
  const upscaled = shownId !== item.id;
  const shown = {
    ...detail,
    ...useQuery({ ...queries.item(shownId), enabled: upscaled }).data,
    ...useQuery({ ...queries.detail(shownId), enabled: upscaled }).data,
  };
  const params = paramsOf(item);
  const loras = lorasOf(params);
  const loraName = useFacetNames(loras.length > 0);
  const references = referencesOf(params);
  const negative = typeof params.negative_prompt === "string" ? params.negative_prompt : "";
  const chat = item.origin === "chat" && Boolean(item.originRef);
  const flow = Boolean(
    item.parentId || derived.length || versions.some(({ parentId }) => parentId === item.id),
  );
  return (
    <Stack gap="lg" fz="sm">
      <TitleNotes item={item} edit={item.deletedAt ? undefined : editNotes} />
      <Caption item={item} />
      <DetailSection title="Origin">
        <Stack gap="sm">
          <OriginRow item={item} />
          {flow && (
            <LineageFlow
              item={item}
              versions={versions}
              derived={derived}
              changes={(source) => changesFrom(source, item, profiles)}
              open={open}
            />
          )}
          {item.setId && (
            <Anchor
              component={Link}
              to={galleryPath(mediaKind(item))}
              state={{ set: item.setId } satisfies GalleryState}
              size="sm"
            >
              {chat && item.setId.startsWith("chat:") ? "Results From This Turn" : "Show Run"}
            </Anchor>
          )}
          <ComparisonLink item={item} />
          {chat && (
            <Anchor
              component={Link}
              to={galleryPath(mediaKind(item))}
              state={{ thread: { origin: "chat", ref: item.originRef! } } satisfies GalleryState}
              size="sm"
            >
              Results From This Chat
            </Anchor>
          )}
        </Stack>
      </DetailSection>
      {item.model && (
        <DetailSection title="Model">
          <Text size="sm">{modelLabel(item, profiles)}</Text>
          {admin && (
            <Text size="xs" c="dimmed">
              {item.model}
            </Text>
          )}
          {typeof paramsOf(item).served === "string" && (
            <Text size="xs" c="dimmed">
              Ran On {modelName({ model: String(paramsOf(item).served) }, profiles)}
            </Text>
          )}
          {item.fallback && (
            <Text size="xs" c="dimmed">
              {item.fallback}
            </Text>
          )}
        </DetailSection>
      )}
      {!!loras.length && (
        <DetailSection title="LoRAs">
          {loras.map((lora) => (
            <Group key={lora.name} wrap="nowrap" gap="xs">
              <Text size="sm" truncate flex={1} miw={0} title={lora.name}>
                {loraName("loras", lora.name)}
              </Text>
              <Badge variant="default" radius="sm" style={{ flexShrink: 0 }}>
                {lora.strength}
              </Badge>
            </Group>
          ))}
        </DetailSection>
      )}
      <DetailSection title="Prompt" copy={item.prompt}>
        <DetailText>{item.prompt || "No prompt recorded."}</DetailText>
      </DetailSection>
      {negative && (
        <DetailSection title="Negative Prompt" copy={negative}>
          <DetailText>{negative}</DetailText>
        </DetailSection>
      )}
      {!!references.length && (
        <DetailSection title="References">
          <Group gap="xs">
            {references.map((reference) => (
              <ReferenceLink key={`${reference.role}:${reference.id}`} {...reference} />
            ))}
          </Group>
          <ReferencedPeople ids={references.map(({ id }) => id)} />
        </DetailSection>
      )}
      <DetailTable title="Settings" rows={settingRows(item)} />
      <DetailTable title="Output" rows={upscaled ? outputRows(shown, item) : outputRows(detail)} />
      <DetailTable title="Timing" rows={timingRows(detail)} inOrder />
    </Stack>
  );
}
