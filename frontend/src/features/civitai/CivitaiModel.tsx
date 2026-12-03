import { Anchor, Button, Group, Select, Stack, Text, Title } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  type CivitaiModelPage,
  type CivitaiPage,
  civitaiCreator,
  civitaiSearch,
  civitaiSiteUrl,
} from "../../../../shared/civitai";
import { post } from "../../api";
import { formatBytes } from "../../ui/bytes";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { type ImportRecord, LibraryImportReview } from "../library/LibraryImportReview";
import { importsQuery } from "../library/queries";
import { CivitaiThumbnail } from "./CivitaiGrid";
import { civitaiModelQuery } from "./queries";

import classes from "./Civitai.module.css";

const count = new Intl.NumberFormat(undefined, { notation: "compact" });

/**
 * One model: what it is, its tags and versions, and the chosen version's sample images. Install
 * starts a Library import of that version, reviewed where Library › Imports reviews it.
 */
export function CivitaiModel({
  page,
  admin,
  onPage,
}: {
  page: CivitaiModelPage;
  admin: boolean;
  onPage: (page: CivitaiPage) => void;
}) {
  const client = useQueryClient();
  const query = useQuery(civitaiModelQuery(page));
  const [versionId, setVersionId] = useState<number>();
  const [reviewId, setReviewId] = useState<string | null>(null);
  const install = useMutation({
    meta: { inlineError: true },
    mutationFn: (url: string) => post<{ import: ImportRecord }>("/api/library/imports", { url }),
    onSuccess: ({ import: record }) => {
      void client.invalidateQueries({ queryKey: importsQuery.queryKey });
      setReviewId(record.id);
    },
  });
  if (query.isPending) return <LoadingState fill label="Loading Model" />;
  if (query.error)
    return <LoadFailed error={query.error}>The model couldn't be loaded.</LoadFailed>;
  const { model } = query.data;
  const version =
    model.versions.find((entry) => entry.id === versionId) ??
    model.versions.find((entry) => entry.installed) ??
    model.versions[0];
  const path = `/models/${model.id}${version ? `?modelVersionId=${version.id}` : ""}`;
  const link = civitaiSiteUrl(path);
  return (
    <div className={classes.scroller} data-scroll-owner>
      <Stack maw={1100} mx="auto">
        <Stack gap={4}>
          <Title order={2} size="h3">
            {model.name}
          </Title>
          <Group gap="xs" c="dimmed">
            <Text size="sm">
              {[
                model.installed && "Installed",
                model.type,
                version?.baseModel,
                `${count.format(model.downloads)} downloads`,
                `${count.format(model.likes)} likes`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {model.creator && (
              <Anchor
                component="button"
                size="sm"
                onClick={() => onPage(civitaiCreator("models", model.creator))}
              >
                {model.creator}
              </Anchor>
            )}
          </Group>
        </Stack>
        {model.tags.length > 0 && (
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
            {model.versions.length > 1 && (
              <Select
                label="Version"
                data={model.versions.map((entry) => ({
                  value: String(entry.id),
                  label: [entry.name, entry.baseModel, entry.installed && "Installed"]
                    .filter(Boolean)
                    .join(" · "),
                }))}
                value={String(version.id)}
                allowDeselect={false}
                onChange={(value) => value && setVersionId(Number(value))}
                w={{ base: "100%", sm: 320 }}
              />
            )}
            {admin && !version.installed && (
              <Button
                leftSection={<icons.download size={16} />}
                disabled={!version.installable || install.isPending}
                onClick={() => install.mutate(link)}
              >
                Install{version.bytes ? ` (${formatBytes(version.bytes)})` : ""}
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
              href={civitaiSiteUrl(path, model.mature)}
              target="_blank"
              rel="noreferrer"
              leftSection={<icons.external size={16} />}
            >
              Open on Civitai
            </Button>
          </Group>
        )}
        {install.error && (
          <Text c="red" size="sm">
            {install.error.message}
          </Text>
        )}
        {version?.trainedWords.length ? (
          <Text size="sm">
            <Text span c="dimmed">
              Trigger words:{" "}
            </Text>
            {version.trainedWords.join(", ")}
          </Text>
        ) : null}
        {version?.images.length ? (
          <div className={classes.samples} role="list" aria-label="Sample Images">
            {version.images.map((picture) => (
              <div key={picture.url} role="listitem">
                <CivitaiThumbnail picture={picture} />
              </div>
            ))}
          </div>
        ) : null}
        {model.description && (
          <Text size="sm" style={{ whiteSpace: "pre-line" }}>
            {model.description}
          </Text>
        )}
      </Stack>
      {reviewId && (
        <LibraryImportReview
          id={reviewId}
          active
          admin={admin}
          onClose={() => setReviewId(null)}
          onOpen={setReviewId}
        />
      )}
    </div>
  );
}
