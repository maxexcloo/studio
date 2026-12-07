import { ActionIcon, Alert, Button, Group, Stack, Tooltip } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Suspense, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { api } from "studio-web";
import { type CivitaiItem, civitaiQueries } from "studio-web/civitai";

import { BrowserFrame } from "../../ui/BrowserFrame";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { useSurfaceKeys } from "../../ui/useSurfaceKeys";
import { type SwipeDirection, useSwipe } from "../../ui/useSwipe";
import { ZoomImage } from "../gallery/lazyMedia";
import {
  NeighbourFrame,
  useStageRecenter,
  useStrip,
  useViewerWheel,
} from "../gallery/ViewerMediaStrip";
import { useStageDraft } from "../generation/openComposer";
import { useRecreate } from "../generation/useRecreate";
import { useWriteRecreation } from "../generation/writeRecreation";
import { type CivitaiPage, civitaiCreator, civitaiSearch } from "./civitai";
import { CivitaiBookmarkToggle } from "./CivitaiBookmarks";
import { CivitaiMediaDetails } from "./CivitaiMediaDetails";
import { civitaiThumb, civitaiVideo, recipeOf } from "./items";

import classes from "../gallery/Browser.module.css";
import viewerClasses from "../gallery/MediaViewer.module.css";

/**
 * One Civitai image or video, played here rather than on its tile: Recreate loads its prompt
 * into the composer on the model chosen there, Recreate with AI imports a promptless image and
 * writes one, and Import saves it to the account's Uploads.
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
  const viewer = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const kind = item.kind === "video" ? "video" : "image";
  const name = kind === "video" ? "Video" : "Image";
  const recipe = recipeOf(item);
  const { recreate, confirm } = useRecreate();
  const upload = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api.request("POST /api/media/import/url", { body: { url: item.url } }),
  });
  const [imported, flash] = useFlash<number>();
  const ai = useWriteRecreation(useStageDraft());
  const moving = !ai.write.isPending && !upload.isPending;
  const move = (direction: SwipeDirection) => {
    if (!moving) return false;
    if (direction === "down") {
      onClose();
      return true;
    }
    const neighbour = direction === "left" ? next : direction === "right" ? previous : undefined;
    if (!neighbour) return false;
    upload.reset();
    onMove(neighbour.id);
    return true;
  };
  const strip = useStrip({ previous: moving && !!previous, next: moving && !!next }, move);
  const arrived = useEffectEvent(() => strip.arrived());
  useLayoutEffect(() => arrived(), [item.id]);
  useStageRecenter(stage, strip.ref);
  useViewerWheel(stage, moving, (direction) => move(direction > 0 ? "left" : "right"));
  const videoSwipe = useSwipe({ gesture: strip.gesture }).handlers;
  const shortcutsId = useSurfaceKeys(viewer, {
    shortcuts: phone ? undefined : { opened: shortcuts, setOpened: setShortcuts },
    onKey: (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? "right" : "left");
      }
    },
  });
  return (
    <BrowserFrame
      title={item.username ? `${name} by ${item.username}` : `Civitai ${name}`}
      onClose={onClose}
      headerActions={
        <>
          {(
            [
              [ChevronLeft, "Previous", "right", previous],
              [ChevronRight, "Next", "left", next],
            ] as const
          ).map(([Icon, label, direction, action]) => (
            <Tooltip key={label} label={label}>
              <ActionIcon
                aria-label={label}
                variant="subtle"
                color="gray"
                disabled={!action || !moving}
                onClick={() => move(direction)}
              >
                <Icon size={18} />
              </ActionIcon>
            </Tooltip>
          ))}
          <CivitaiBookmarkToggle
            target={{ kind: "media", id: item.id, name: `${name} ${item.id}` }}
          />
          {!phone && (
            <ShortcutsPopover
              id={shortcutsId}
              shortcuts={[{ keys: [["←"], ["→"]], action: "Previous or Next" }]}
              opened={shortcuts}
              setOpened={setShortcuts}
              position="bottom-end"
            />
          )}
        </>
      }
      actions={
        <>
          <Button
            size="compact-sm"
            variant="default"
            disabled={imported === item.id || upload.isPending}
            onClick={() => upload.mutate(undefined, { onSuccess: () => flash(item.id) })}
          >
            {imported === item.id ? "Imported" : "Import"}
          </Button>
          {recipe ? (
            <Button size="compact-sm" onClick={() => recreate(kind, recipe)}>
              Recreate
            </Button>
          ) : (
            <Button
              size="compact-sm"
              disabled={kind !== "image" || !ai.profile || !moving}
              onClick={() =>
                ai.write.mutate({
                  image: false,
                  media: async () => (upload.data ?? (await upload.mutateAsync())).id,
                  model: ai.profile!.id,
                })
              }
            >
              Recreate with AI
            </Button>
          )}
        </>
      }
      busy={upload.isPending}
    >
      <div className={classes.viewer} ref={viewer}>
        <div className={classes.stage} ref={setStage}>
          <div ref={strip.ref} className={viewerClasses.mediaStrip}>
            {(
              [
                ["previous", previous],
                ["next", next],
              ] as const
            ).map(
              ([side, neighbour]) =>
                neighbour && (
                  <NeighbourFrame
                    key={side}
                    side={side}
                    src={neighbour.kind === "video" ? civitaiThumb(neighbour.url) : neighbour.url}
                    width={neighbour.width}
                    height={neighbour.height}
                    referrerPolicy="no-referrer"
                  />
                ),
            )}
            {kind === "video" ? (
              <video
                className={classes.media}
                src={civitaiVideo(item.url, phone ? 720 : 1080)}
                poster={civitaiThumb(item.url)}
                controls
                autoPlay
                loop
                playsInline
                {...videoSwipe}
              />
            ) : (
              <Suspense fallback={null}>
                <ZoomImage
                  mediaId={String(item.id)}
                  src={item.url}
                  placeholder={civitaiThumb(item.url)}
                  width={item.width}
                  height={item.height}
                  alt=""
                  swipe={strip.gesture}
                  doubleClickZoom
                  referrerPolicy="no-referrer"
                />
              </Suspense>
            )}
          </div>
        </div>
        <Stack component="aside" aria-label="Civitai Details" className={classes.viewerDetails}>
          <Stack className={classes.metadata}>
            <CivitaiMediaDetails
              item={item}
              onCreator={() => onPage(civitaiCreator(`${kind}s`, item.username))}
            />
            {!!item.tags?.length && (
              <Group gap={6} role="list" aria-label="Tags">
                {item.tags.map(({ id, name }) => (
                  <div key={id} role="listitem">
                    <Button
                      size="compact-xs"
                      radius="xl"
                      variant="light"
                      onClick={() => onPage(civitaiSearch(`${kind}s`, { tag: name, tagId: id }))}
                    >
                      {name}
                    </Button>
                  </div>
                ))}
              </Group>
            )}
            {upload.error && <Alert color="red">{upload.error.message}</Alert>}
          </Stack>
        </Stack>
      </div>
      {confirm}
    </BrowserFrame>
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
