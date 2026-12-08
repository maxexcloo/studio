import { Anchor, Badge, Group, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type CivitaiItem, civitaiQueries } from "studio-web/civitai";

import { formatDateTime } from "../../ui/dates";
import { DetailSection, DetailTable, DetailText } from "../../ui/DetailSection";
import { AIMetadataBadge, AIMetadataDetails } from "../gallery/AIMetadata";
import { civitaiRating, civitaiSiteUrl } from "./civitai";
import {
  type CivitaiResource,
  count,
  mature,
  metaOf,
  ratingBits,
  reactionsOf,
  resourcesOf,
  text,
} from "./items";

function Resource({ item }: { item: CivitaiResource }) {
  const version = useQuery({
    ...civitaiQueries.version(item.versionId ?? 0),
    enabled: item.versionId !== undefined,
  }).data;
  const path = version?.modelId && `/models/${version.modelId}?modelVersionId=${version.id}`;
  const label =
    [version?.model.name, version?.name].filter(Boolean).join(" · ") ||
    item.name ||
    (item.versionId ? `Version ${item.versionId}` : item.hash);
  const detail = [version?.model.type ?? item.type, version?.baseModel].filter(Boolean).join(" · ");
  return (
    <Group gap="xs" wrap="nowrap" align="start">
      <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        {path ? (
          <Anchor
            size="sm"
            href={civitaiSiteUrl(path, Boolean(version.model.nsfw))}
            target="_blank"
            rel="noreferrer"
          >
            {label}
          </Anchor>
        ) : (
          <Text size="sm">{label}</Text>
        )}
        {detail && (
          <Text size="xs" c="dimmed">
            {detail}
          </Text>
        )}
      </div>
      {item.weight !== undefined && (
        <Badge variant="default" radius="sm" aria-label={`Weight ${item.weight}`}>
          {item.weight}
        </Badge>
      )}
    </Group>
  );
}

export function CivitaiMediaDetails({
  item,
  onCreator,
}: {
  item: CivitaiItem;
  onCreator: () => void;
}) {
  const meta = metaOf(item);
  const prompt = text(meta.prompt);
  const negative = text(meta.negativePrompt);
  const resources = resourcesOf(item);
  const size = item.width > 0 && item.height > 0 ? `${item.width} × ${item.height}` : undefined;
  const generatedSize = text(meta.Size).replace("x", " × ") || undefined;
  const reactions = item.stats && reactionsOf(item.stats);
  const embedded = useQuery({
    ...civitaiQueries.metadata(item.id),
    enabled: item.kind === "image",
  }).data?.metadata;
  return (
    <>
      <AIMetadataBadge metadata={embedded} />
      <DetailTable
        title="Media Details"
        rows={[
          [
            "Creator",
            item.username && (
              <Anchor component="button" size="sm" onClick={onCreator}>
                {item.username}
              </Anchor>
            ),
          ],
          ["Base Model", item.baseModel],
          ["Date", item.createdAt && formatDateTime(item.createdAt)],
          ["Model", text(meta.Model) || undefined],
          ["NSFW Rating", civitaiRating(ratingBits(item.nsfwLevel))],
          ["Reactions", reactions ? count.format(reactions) : undefined],
          ["Size", size],
          [
            "Source",
            <Anchor
              key="source"
              size="sm"
              href={civitaiSiteUrl(`/images/${item.id}`, mature(item.nsfwLevel))}
              target="_blank"
              rel="noreferrer"
            >
              Open on Civitai
            </Anchor>,
          ],
        ]}
      />
      {resources.length > 0 && (
        <DetailSection title="Resources">
          {resources.map((resource, index) => (
            <Resource
              key={`${resource.versionId ?? resource.name ?? resource.hash}:${index}`}
              item={resource}
            />
          ))}
        </DetailSection>
      )}
      {prompt ? (
        <DetailSection title="Prompt" copy={prompt}>
          <DetailText>{prompt}</DetailText>
        </DetailSection>
      ) : embedded?.prompt ? (
        <AIMetadataDetails metadata={embedded} />
      ) : (
        <Text size="sm" c="dimmed">
          Civitai has no prompt for this {item.kind}.
        </Text>
      )}
      {negative && (
        <DetailSection title="Negative Prompt" copy={negative}>
          <DetailText>{negative}</DetailText>
        </DetailSection>
      )}
      <DetailTable
        title="Settings"
        rows={[
          ["CFG", text(meta.cfgScale) || undefined],
          ["Sampler", text(meta.sampler) || undefined],
          ["Seed", text(meta.seed) || undefined],
          ["Size", generatedSize !== size ? generatedSize : undefined],
          ["Steps", text(meta.steps) || undefined],
        ]}
      />
    </>
  );
}
