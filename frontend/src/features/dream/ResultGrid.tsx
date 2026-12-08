import {
  AspectRatio,
  Badge,
  Button,
  Card,
  Center,
  Group,
  SimpleGrid,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { useState } from "react";

import type { Action } from "../../ui/actions";
import { formatDateTime } from "../../ui/dates";
import { ViewerFrame } from "../gallery/lazyMedia";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { choiceLabels } from "./cards";
import { type Result, resultPicture } from "./results";

import classes from "./DreamPage.module.css";

/** A result's still, the video's poster for a clip. */
export function Thumbnail({ media, title }: { media: number; title: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={classes.still}>
      {!failed && (
        <img src={mediaThumb(media)} alt={title} loading="lazy" onError={() => setFailed(true)} />
      )}
    </div>
  );
}

/** The more of a paged list, with retry once a page failed. */
export type Paging = {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => unknown;
};

/** Loads the next page on request, offering Retry once one failed. */
export function LoadMore({ paging }: { paging: Paging }) {
  if (!paging.hasNextPage) return null;
  return (
    <Center pb="md">
      <Button
        variant="default"
        size="sm"
        disabled={paging.isFetchingNextPage}
        onClick={() => void paging.fetchNextPage()}
      >
        {paging.isFetchNextPageError ? "Retry Loading" : "Load More"}
      </Button>
    </Center>
  );
}

/**
 * Results as cards: each opens the viewer over the list, carries its verdict and Dream's score
 * as badges, and may offer one action of its own (`action`), which the viewer offers too. `dated`
 * adds each result's time beneath.
 */
export function ResultGrid({
  results,
  label,
  action,
  paging,
  dated = false,
}: {
  results: Result[];
  label: string;
  dated?: boolean;
  action?: (result: Result) => Action | undefined;
  paging?: Paging;
}) {
  const [viewing, setViewing] = useState<string>();
  const pictures = results.map(resultPicture);
  const current = pictures.find((picture) => picture.result.key === viewing);
  const viewerAction = current && action?.(current.result);
  return (
    <>
      <SimpleGrid cols={{ base: 2, sm: 3, md: 5, lg: 6 }} spacing="sm" pb="md" aria-label={label}>
        {results.map((result) => {
          const own = action?.(result);
          return (
            <Card key={result.key} withBorder padding={0}>
              <UnstyledButton
                aria-label={`View ${result.title}`}
                onClick={() => setViewing(result.key)}
              >
                <AspectRatio ratio={1}>
                  <Thumbnail media={result.media} title={result.title} />
                </AspectRatio>
              </UnstyledButton>
              <Group gap={4} px="sm" py="xs" wrap="nowrap">
                <Text size="xs" c="dimmed" lineClamp={2} flex={1}>
                  {result.title}
                </Text>
                {result.choice && (
                  <Badge
                    size="xs"
                    variant="light"
                    color={result.choice === "pass" ? "red" : undefined}
                  >
                    {choiceLabels[result.choice] ?? "Failed"}
                  </Badge>
                )}
                {result.review !== undefined && (
                  <Badge size="xs" variant="default">
                    {result.review}/10
                  </Badge>
                )}
              </Group>
              {dated && (
                <Text size="xs" c="dimmed" px="sm" pb="xs">
                  {formatDateTime(result.at)}
                </Text>
              )}
              {own && (
                <Button
                  m="xs"
                  size="compact-sm"
                  variant="subtle"
                  leftSection={own.icon && <own.icon size={14} />}
                  disabled={own.disabled}
                  onClick={own.onClick}
                  aria-label={`${own.label} ${result.title}`}
                >
                  {own.label}
                </Button>
              )}
            </Card>
          );
        })}
      </SimpleGrid>
      {paging && <LoadMore paging={paging} />}
      {current && (
        <ViewerFrame
          item={current}
          items={pictures}
          navigate={(picture) => setViewing(picture.result.key)}
          close={() => setViewing(undefined)}
          heading={{ title: current.result.title, at: current.result.at, meta: "" }}
          actions={
            viewerAction && {
              label: `${label} Actions`,
              labelled: [viewerAction.id],
              groups: [[{ ...viewerAction, emphasis: "filled" }]],
            }
          }
        />
      )}
    </>
  );
}
