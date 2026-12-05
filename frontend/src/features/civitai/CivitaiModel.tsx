import { Anchor, Button, Group, Select, Stack, Text, Title } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { civitaiQueries } from "studio-web/civitai";

import {
  type CivitaiItemPage,
  type CivitaiPage,
  civitaiCreator,
  civitaiSearch,
  civitaiSiteUrl,
} from "../../../shared/civitai";
import { formatBytes } from "../../ui/bytes";
import { formatDate } from "../../ui/dates";
import { DetailSection, DetailTable, DetailText } from "../../ui/DetailSection";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { BrowserThumbnail } from "../gallery/BrowserGrid";
import { picture, plainText, text } from "./items";

import classes from "../gallery/Browser.module.css";

const count = new Intl.NumberFormat("en-AU");
const rating = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 2 });
const permission = (value?: boolean) =>
  value === undefined ? undefined : value ? "Allowed" : "Restricted";

/**
 * One model: what it is, its tags and versions, and the chosen version's sample images.
 * Administrators add a version to Library as a Civitai reference.
 */
export function CivitaiModel({
  page,
  admin,
  onPage,
}: {
  page: CivitaiItemPage;
  admin: boolean;
  onPage: (page: CivitaiPage) => void;
}) {
  const query = useQuery(civitaiQueries.model(page.id));
  const [versionId, setVersionId] = useState<number>();
  const add = useMutation({
    meta: { inlineError: true },
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/civitai/model-versions/{id}/import", {
        params: { id: String(id) },
      }),
  });
  if (query.isPending) return <LoadingState fill label="Loading Model" />;
  if (query.error)
    return <LoadFailed error={query.error}>The model couldn't be loaded.</LoadFailed>;
  const model = query.data;
  const versions = model.modelVersions ?? [];
  const version =
    versions.find((entry) => entry.id === versionId) ??
    versions.find((entry) => entry.imported) ??
    versions[0];
  const path = `/models/${model.id}${version ? `?modelVersionId=${version.id}` : ""}`;
  const files = version?.files ?? [];
  const commercial = model.allowCommercialUse;
  const description = plainText(model.description);
  return (
    <div className={classes.scroller} data-scroll-owner>
      <Stack maw={1100} mx="auto">
        <Stack gap={4}>
          <Title order={2} size="h3">
            {model.name}
          </Title>
          <Group gap="xs" c="dimmed">
            {model.installed && <Text size="sm">Installed</Text>}
            {model.creator && (
              <Anchor
                component="button"
                size="sm"
                onClick={() => onPage(civitaiCreator("models", model.creator!.username))}
              >
                {model.creator.username}
              </Anchor>
            )}
          </Group>
        </Stack>
        {!!model.tags?.length && (
          <Group gap={6} role="list" aria-label="Tags">
            {model.tags.map((tag) => (
              <Button
                key={tag}
                role="listitem"
                size="compact-xs"
                radius="xl"
                variant="light"
                onClick={() => onPage(civitaiSearch("models", { tag }))}
              >
                {tag}
              </Button>
            ))}
          </Group>
        )}
        {version && (
          <Group gap="xs" align="flex-end">
            {versions.length > 1 && (
              <Select
                label="Version"
                data={versions.map((entry) => ({
                  value: String(entry.id),
                  label: [entry.name, entry.baseModel, entry.imported && "In Library"]
                    .filter(Boolean)
                    .join(" · "),
                }))}
                value={String(version.id)}
                allowDeselect={false}
                onChange={(value) => value && setVersionId(Number(value))}
                w={{ base: "100%", sm: 320 }}
              />
            )}
            {admin && (
              <Button
                leftSection={<icons.library size={16} />}
                disabled={version.imported || add.isPending}
                onClick={() => add.mutate(version.id)}
              >
                {version.imported ? "In Library" : "Add to Library"}
              </Button>
            )}
            <Button
              variant="default"
              leftSection={<icons.image size={16} />}
              onClick={() => onPage(civitaiSearch("images", { modelVersionId: version.id }))}
            >
              Images
            </Button>
            <Button
              variant="default"
              component="a"
              href={civitaiSiteUrl(path, model.nsfw)}
              target="_blank"
              rel="noreferrer"
              leftSection={<icons.external size={16} />}
            >
              Open on Civitai
            </Button>
          </Group>
        )}
        {add.error && (
          <Text c="red" size="sm">
            {add.error.message}
          </Text>
        )}
        <DetailTable
          title="Model Details"
          rows={[
            ["Base Model", version?.baseModel],
            ["Downloads", model.stats && count.format(model.stats.downloadCount)],
            ["Likes", model.stats && count.format(model.stats.thumbsUpCount)],
            ["Mature", model.nsfw ? "Yes" : undefined],
            ["Rating", model.stats?.ratingCount ? rating.format(model.stats.rating) : undefined],
            [
              "Ratings",
              model.stats?.ratingCount ? count.format(model.stats.ratingCount) : undefined,
            ],
            ["Type", model.type],
          ]}
        />
        {version && (
          <DetailTable
            title="Version Details"
            rows={[
              [
                "Version",
                version.name && (
                  <Anchor href={civitaiSiteUrl(path, model.nsfw)} target="_blank" rel="noreferrer">
                    {version.name}
                  </Anchor>
                ),
              ],
              [
                "Published",
                version.publishedAt && Number.isFinite(Date.parse(version.publishedAt))
                  ? formatDate(version.publishedAt)
                  : undefined,
              ],
              [
                "Files",
                files.length ? (
                  <Stack gap={4}>
                    {files.map(({ name, sizeKB }) => (
                      <Text size="sm" key={name}>
                        {name} · {formatBytes(sizeKB * 1024)}
                      </Text>
                    ))}
                  </Stack>
                ) : undefined,
              ],
            ]}
          />
        )}
        {!!version?.trainedWords?.length && (
          <DetailSection title="Trigger Words" copy={version.trainedWords.join(", ")}>
            <DetailText>{version.trainedWords.join(", ")}</DetailText>
          </DetailSection>
        )}
        <DetailTable
          title="Licence & Permissions"
          rows={[
            [
              "Commercial Use",
              Array.isArray(commercial) ? commercial.map(text).join(", ") : text(commercial),
            ],
            ["Derivatives", permission(model.allowDerivatives)],
            ["Different Licence", permission(model.allowDifferentLicense)],
            ["Without Credit", permission(model.allowNoCredit)],
          ]}
        />
        {version?.images?.length ? (
          <div className={classes.samples} role="list" aria-label="Sample Images">
            {version.images.map((image) => (
              <div key={image.url} role="listitem">
                <BrowserThumbnail picture={picture(image)} />
              </div>
            ))}
          </div>
        ) : null}
        {description && (
          <Text size="sm" style={{ whiteSpace: "pre-line" }}>
            {description}
          </Text>
        )}
      </Stack>
    </div>
  );
}
