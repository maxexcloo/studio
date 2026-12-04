import { ActionIcon, Alert, Button, Group, Stack, Tooltip } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import {
  type CivitaiPage,
  civitaiCreator,
  civitaiSearch,
  civitaiSiteUrl,
} from "../../../../shared/civitai";
import { post } from "../../api";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { layerAbove } from "../../ui/popupClicks";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { useGroupFeature } from "../auth/AccountGate";
import { useGalleryUpload } from "../gallery/GalleryImport";
import { ZoomImage } from "../gallery/lazyMedia";
import type { SwipeDirection } from "../gallery/swipe";
import {
  NeighbourFrame,
  useStageRecenter,
  useStrip,
  useTouchSwipe,
  useViewerWheel,
} from "../gallery/ViewerMediaStrip";
import { useGeneration } from "../generation/GenerationProvider";
import { useLoadInspiration } from "../library/InspirationPreset";
import { CivitaiMediaDetails } from "./CivitaiMediaDetails";
import type { CivitaiImage } from "./queries";

import viewerClasses from "../gallery/MediaViewer.module.css";
import classes from "./Civitai.module.css";

/**
 * One Civitai image or video, played here rather than on its tile: Recreate loads its prompt and
 * settings into the composer on the model chosen there, and administrators Import it into the
 * gallery and Library as Civitai inspiration.
 */
export function CivitaiMedia({
  item,
  admin,
  onPage,
  previous,
  next,
  onMove,
  onClose,
}: {
  item: CivitaiImage;
  admin: boolean;
  onPage: (page: CivitaiPage) => void;
  previous?: CivitaiImage;
  next?: CivitaiImage;
  onMove: (id: number) => void;
  onClose: () => void;
}) {
  const phone = usePhone();
  const viewer = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const kind = item.type;
  const name = kind === "video" ? "Video" : "Image";
  const path = `/images/${item.id}`;
  const link = civitaiSiteUrl(path);
  const { draftForKind, profiles } = useGeneration();
  const inspiration = useLoadInspiration();
  const upload = useGalleryUpload(() => {});
  const [imported, flash] = useFlash<number>();
  const canDescribe = useGroupFeature("promptAssistant") && kind === "image" && !item.recipe;
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), [item.id]);
  const describe = useMutation({
    mutationFn: (signal: AbortSignal) =>
      post<{ prompt: string; negative: string }>(
        `/api/civitai/images/${item.id}/describe`,
        {},
        signal,
      ),
    meta: { inlineError: true },
  });
  const moving = !describe.isPending && !upload.link.isPending;
  const move = (direction: SwipeDirection) => {
    if (!moving) return false;
    if (direction === "down") {
      onClose();
      return true;
    }
    const neighbour = direction === "left" ? next : direction === "right" ? previous : undefined;
    if (!neighbour) return false;
    describe.reset();
    upload.link.reset();
    onMove(neighbour.id);
    return true;
  };
  const strip = useStrip({ previous: moving && !!previous, next: moving && !!next }, move);
  useLayoutEffect(() => strip.arrived(), [item.id]);
  useStageRecenter(stage, strip.ref);
  useViewerWheel(stage, moving, (direction) => move(direction > 0 ? "left" : "right"));
  const videoSwipe = useTouchSwipe(strip.gesture);
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!viewer.current || event.defaultPrevented || layerAbove(viewer.current, event)) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, video, [contenteditable]")) return;
    if (event.key === "?" && !phone) setShortcuts((open) => !open);
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      move(event.key === "ArrowLeft" ? "right" : "left");
    }
  });
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => shortcut(event);
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, []);
  const recreate = (recipe: NonNullable<CivitaiImage["recipe"]>) => {
    const profileId = draftForKind(kind).input.profileId;
    inspiration.load(
      { id: `civitai:${item.id}`, name: `Civitai ${item.id}`, type: kind, ...recipe },
      profiles.find((profile) => profile.id === profileId && profile.kind === kind),
      false,
    );
  };
  return (
    <BrowserFrame
      title={item.creator ? `${name} by ${item.creator}` : `Civitai ${name}`}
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
          {!phone && (
            <ShortcutsPopover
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
          {admin && (
            <Button
              size="compact-sm"
              variant="default"
              disabled={imported === item.id || upload.link.isPending}
              onClick={() =>
                upload.link.mutate(link, {
                  onSuccess: (result) => {
                    if (result.import?.state !== "failed") flash(item.id);
                  },
                })
              }
            >
              {imported === item.id ? "Imported" : "Import"}
            </Button>
          )}
          <Button
            size="compact-sm"
            disabled={describe.isPending || (!item.recipe && !canDescribe)}
            onClick={() => {
              if (item.recipe) return recreate(item.recipe);
              const controller = new AbortController();
              request.current = controller;
              describe.mutate(controller.signal, {
                onSuccess: (recipe) => recreate({ ...recipe, settings: {}, warnings: [] }),
              });
            }}
          >
            {canDescribe ? "Recreate with AI" : "Recreate"}
          </Button>
        </>
      }
      busy={upload.link.isPending}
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
                    src={neighbour.type === "video" ? neighbour.thumbnailUrl : neighbour.url}
                    width={neighbour.width}
                    height={neighbour.height}
                    referrerPolicy="no-referrer"
                  />
                ),
            )}
            {kind === "video" ? (
              <video
                className={classes.media}
                src={item.url}
                poster={item.thumbnailUrl}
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
                  placeholder={item.thumbnailUrl}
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
              onCreator={() => onPage(civitaiCreator(`${kind}s`, item.creator))}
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
            {upload.link.error && <Alert color="red">{upload.link.error.message}</Alert>}
            {describe.error && <Alert color="red">{describe.error.message}</Alert>}
          </Stack>
        </Stack>
      </div>
      {inspiration.confirm}
    </BrowserFrame>
  );
}
