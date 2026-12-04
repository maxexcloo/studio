import { ActionIcon, Alert, Anchor, Button, Group, Stack, Text, Tooltip } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Suspense, useEffect, useEffectEvent, useRef, useState } from "react";

import {
  type CivitaiPage,
  civitaiCreator,
  civitaiSearch,
  civitaiSiteUrl,
} from "../../../../shared/civitai";
import { post } from "../../api";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { layerAbove } from "../../ui/popupClicks";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { useGroupFeature } from "../auth/AccountGate";
import { useGalleryUpload } from "../gallery/GalleryImport";
import { ZoomImage } from "../gallery/lazyMedia";
import type { SwipeGesture } from "../gallery/swipe";
import { useTouchSwipe } from "../gallery/ViewerMediaStrip";
import { useGeneration } from "../generation/GenerationProvider";
import { useLoadInspiration } from "../library/InspirationPreset";
import type { CivitaiImage } from "./queries";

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
  onPrevious,
  onNext,
  onClose,
}: {
  item: CivitaiImage;
  admin: boolean;
  onPage: (page: CivitaiPage) => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onClose: () => void;
}) {
  const phone = usePhone();
  const stage = useRef<HTMLDivElement>(null);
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
  const move = (direction: "left" | "right") => {
    if (!moving) return;
    const change = direction === "left" ? onNext : onPrevious;
    if (!change) return;
    describe.reset();
    upload.link.reset();
    change();
  };
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!stage.current || event.defaultPrevented || layerAbove(stage.current, event)) return;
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
  const swipe: SwipeGesture = {
    move() {},
    release(direction) {
      if (direction === "left" || direction === "right") move(direction);
      else if (direction === "down" && moving) onClose();
    },
  };
  const videoSwipe = useTouchSwipe(swipe);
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
              [ChevronLeft, "Previous", "right", onPrevious],
              [ChevronRight, "Next", "left", onNext],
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
      busy={upload.link.isPending}
    >
      <div className={classes.viewer} ref={stage}>
        <div className={classes.stage}>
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
                swipe={swipe}
                doubleClickZoom
                referrerPolicy="no-referrer"
              />
            </Suspense>
          )}
        </div>
        <Stack className={classes.viewerDetails}>
          <Group gap="xs">
            <Text size="sm" c="dimmed">
              {[item.baseModel, `${item.likes} likes`].filter(Boolean).join(" · ")}
            </Text>
            {item.creator && (
              <Anchor
                component="button"
                size="sm"
                onClick={() => onPage(civitaiCreator(`${kind}s`, item.creator))}
              >
                More by {item.creator}
              </Anchor>
            )}
          </Group>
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
          {item.recipe ? (
            <Text size="sm" style={{ whiteSpace: "pre-line" }}>
              {item.recipe.prompt}
            </Text>
          ) : (
            <Text size="sm" c="dimmed">
              Civitai has no prompt for this {name.toLowerCase()}.
            </Text>
          )}
          {upload.link.error && <Alert color="red">{upload.link.error.message}</Alert>}
          {describe.error && <Alert color="red">{describe.error.message}</Alert>}
          <DialogFooter
            secondary={[
              {
                label: "Open on Civitai",
                onClick: () =>
                  window.open(civitaiSiteUrl(path, item.mature), "_blank", "noopener,noreferrer"),
              },
              ...(admin
                ? [
                    {
                      label: imported === item.id ? "Imported" : "Import",
                      disabled: imported === item.id,
                      loading: upload.link.isPending,
                      onClick: () => upload.link.mutate(link, { onSuccess: () => flash(item.id) }),
                    },
                  ]
                : []),
            ]}
          >
            <Button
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
          </DialogFooter>
        </Stack>
      </div>
      {inspiration.confirm}
    </BrowserFrame>
  );
}
