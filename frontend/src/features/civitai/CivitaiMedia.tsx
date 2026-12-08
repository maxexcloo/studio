import { Alert, Button, Group } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "studio-web";
import { type CivitaiItem, civitaiQueries } from "studio-web/civitai";

import { ActionBarGroups } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { type BrowserMedia, BrowserViewer } from "../gallery/BrowserViewer";
import { useImportedActions } from "../gallery/useImportedActions";
import { type CivitaiPage, civitaiCreator, civitaiSearch } from "./civitai";
import { CivitaiBookmarkToggle } from "./CivitaiBookmarks";
import { CivitaiMediaDetails } from "./CivitaiMediaDetails";
import { civitaiVideo, recipeOf } from "./items";

/** A Civitai item as the viewer shows it: a video transcoded to the screen's size. */
const shown = (item: CivitaiItem, phone: boolean): BrowserMedia => ({
  key: item.id,
  kind: item.kind === "video" ? "video" : "image",
  url: item.kind === "video" ? civitaiVideo(item.url, phone ? 720 : 1080) : item.url,
  thumbnail: item.thumbnail,
  width: item.width,
  height: item.height,
});

/**
 * One Civitai image or video in the browsers' viewer. Import saves the original to Uploads with
 * its prompt;
 * Animate, Recreate with AI and Reference in Composer import it first, and Recreate loads its
 * prompt into the composer.
 */
export function CivitaiMedia({
  item,
  onPage,
  previous,
  next,
  onMove,
  onClose,
}: {
  item: CivitaiItem;
  onPage: (page: CivitaiPage) => void;
  previous?: CivitaiItem;
  next?: CivitaiItem;
  onMove: (id: number) => void;
  onClose: () => void;
}) {
  const phone = usePhone();
  const kind = item.kind === "video" ? "video" : "image";
  const name = kind === "video" ? "Video" : "Image";
  const upload = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("POST /api/plugins/civitai/media/{id}/import", {
        params: { id: String(item.id) },
      }),
  });
  const [imported, flash] = useFlash<number>();
  const media = async () => upload.data ?? (await upload.mutateAsync());
  const more = useImportedActions({ kind, media, recipe: recipeOf(item) });
  return (
    <BrowserViewer
      title={item.username ? `${name} by ${item.username}` : `Civitai ${name}`}
      media={shown(item, phone)}
      previous={previous && shown(previous, phone)}
      next={next && shown(next, phone)}
      moving={!more.busy && !upload.isPending}
      onMove={(to) => {
        upload.reset();
        onMove(Number(to.key));
      }}
      onClose={onClose}
      headerActions={
        <CivitaiBookmarkToggle
          target={{ kind: "media", id: item.id, name: `${name} ${item.id}` }}
        />
      }
      actions={
        <ActionBarGroups
          groups={[
            [
              {
                id: "import",
                label: imported === item.id ? "Imported" : "Import",
                icon: icons.import,
                disabled: imported === item.id,
                loading: upload.isPending,
                onClick: () => upload.mutate(undefined, { onSuccess: () => flash(item.id) }),
              },
            ],
            more.actions,
          ]}
          labelled={["import", "recreate", "recreate-ai", "animate"]}
          fit
        />
      }
      busy={upload.isPending}
      details={
        <>
          <CivitaiMediaDetails
            item={item}
            onCreator={() => onPage(civitaiCreator(`${kind}s`, item.username))}
          />
          {!!item.tags?.length && (
            <Group gap={6} role="list" aria-label="Tags">
              {item.tags.map(({ id, name: tag }) => (
                <div key={id} role="listitem">
                  <Button
                    size="compact-xs"
                    radius="xl"
                    variant="light"
                    onClick={() => onPage(civitaiSearch(`${kind}s`, { tag, tagId: id }))}
                  >
                    {tag}
                  </Button>
                </div>
              ))}
            </Group>
          )}
          {upload.error && <Alert color="red">{upload.error.message}</Alert>}
        </>
      }
    >
      {more.dialogs}
    </BrowserViewer>
  );
}

/** A saved image or video, opened alone from Lists. */
export function CivitaiMediaPage({
  id,
  onPage,
  onClose,
}: {
  id: number;
  onPage: (page: CivitaiPage) => void;
  onClose: () => void;
}) {
  const item = useQuery(civitaiQueries.mediaItem(id));
  if (item.data)
    return <CivitaiMedia item={item.data} onMove={() => {}} onPage={onPage} onClose={onClose} />;
  return item.error ? (
    <LoadFailed error={item.error}>The media couldn't be loaded.</LoadFailed>
  ) : (
    <LoadingState fill label="Loading Media" />
  );
}
