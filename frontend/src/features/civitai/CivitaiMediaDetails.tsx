import { Anchor, Badge, Group, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import { civitaiRating, civitaiSiteUrl } from "../../../../shared/civitai";
import { formatDateTime } from "../../ui/dates";
import { DetailSection, DetailTable, DetailText } from "../../ui/DetailSection";
import { type CivitaiImage, type CivitaiResource, civitaiResourceVersionQuery } from "./queries";

const number = new Intl.NumberFormat("en-AU");

function Resource({ item }: { item: CivitaiResource }) {
  const version = useQuery(civitaiResourceVersionQuery(item.versionId)).data?.version;
  const path = version?.modelId && `/models/${version.modelId}?modelVersionId=${version.id}`;
  const label =
    [version?.model, version?.name].filter(Boolean).join(" · ") ||
    item.name ||
    (item.versionId ? `Version ${item.versionId}` : item.hash);
  const detail = [version?.type ?? item.type, version?.baseModel].filter(Boolean).join(" · ");
  return (
    <Group gap="xs" wrap="nowrap" align="start">
      <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        {path ? (
          <Anchor
            size="sm"
            href={civitaiSiteUrl(path, version.mature)}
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
      {item.weight != null && (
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
  item: CivitaiImage;
  onCreator: () => void;
}) {
  const metadata = item.metadata;
  const prompt = metadata?.prompt ?? item.recipe?.prompt;
  const negative = metadata?.negative ?? item.recipe?.negative;
  const settings = { ...item.recipe?.settings, ...metadata?.settings };
  const recorded = (key: string) => {
    const value = settings[key];
    return typeof value === "number" || typeof value === "string" ? value : undefined;
  };
  const size = item.width > 0 && item.height > 0 ? `${item.width} × ${item.height}` : undefined;
  const generatedSize =
    recorded("width") && recorded("height")
      ? `${recorded("width")} × ${recorded("height")}`
      : undefined;
  const reactions = [
    ["comments", "Comments"],
    ["cries", "Cries"],
    ["dislikes", "Dislikes"],
    ["hearts", "Hearts"],
    ["laughs", "Laughs"],
    ["likes", "Likes"],
  ] as const;
  return (
    <>
      <DetailTable
        title="Media Details"
        rows={[
          ["Base Model", item.baseModel],
          [
            "Creator",
            item.creator && (
              <Anchor component="button" size="sm" onClick={onCreator}>
                {item.creator}
              </Anchor>
            ),
          ],
          ["Date", metadata?.createdAt && formatDateTime(metadata.createdAt)],
          ["Model", metadata?.model],
          ["NSFW Rating", civitaiRating(metadata?.browsingLevel)],
          ["Size", size],
          [
            "Source",
            <Anchor
              key="source"
              size="sm"
              href={civitaiSiteUrl(`/images/${item.id}`, item.mature)}
              target="_blank"
              rel="noreferrer"
            >
              Open on Civitai
            </Anchor>,
          ],
        ]}
      />
      {!!metadata?.resources?.length && (
        <DetailSection title="Resources">
          {metadata.resources.map((resource, index) => (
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
      ) : (
        <Text size="sm" c="dimmed">
          Civitai has no prompt for this {item.type}.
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
          ["CFG", recorded("cfg")],
          ["FPS", recorded("fps")],
          ["Frames", recorded("frames")],
          ["Sampler", recorded("sampler")],
          ["Schedule", recorded("scheduler")],
          ["Seed", recorded("seed")],
          ["Size", generatedSize !== size ? generatedSize : undefined],
          ["Steps", recorded("steps")],
        ]}
      />
      <DetailTable
        title="Reactions"
        rows={reactions.map(([key, label]) => {
          const value = metadata?.reactions[key];
          return [label, value === undefined ? undefined : number.format(value)];
        })}
      />
    </>
  );
}
