import { Alert, Anchor, Button, Group, Stack, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  type CivitaiPage,
  civitaiCreator,
  civitaiSearch,
  civitaiSiteUrl,
} from "../../../../shared/civitai";
import { post } from "../../api";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { useFlash } from "../../ui/useFlash";
import { useGroupFeature } from "../auth/AccountGate";
import { useGalleryUpload } from "../gallery/GalleryImport";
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
  onClose,
}: {
  item: CivitaiImage;
  admin: boolean;
  onPage: (page: CivitaiPage) => void;
  onClose: () => void;
}) {
  const id = `civitai-${item.id}`;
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
  const recreate = (recipe: NonNullable<CivitaiImage["recipe"]>) => {
    const profileId = draftForKind(kind).input.profileId;
    inspiration.load(
      { id: `civitai:${item.id}`, name: `Civitai ${item.id}`, type: kind, ...recipe },
      profiles.find((profile) => profile.id === profileId && profile.kind === kind),
      false,
    );
  };
  return (
    <PhoneModal
      id={id}
      opened
      size="xl"
      title={item.creator ? `${name} by ${item.creator}` : `Civitai ${name}`}
      onClose={closeWhenTop(id, onClose)}
      closeButtonProps={{ "aria-label": "Close" }}
    >
      <Stack>
        {kind === "video" ? (
          <video
            className={classes.media}
            src={item.url}
            poster={item.thumbnailUrl}
            controls
            autoPlay
            loop
            playsInline
          />
        ) : (
          <img className={classes.media} src={item.url} alt="" referrerPolicy="no-referrer" />
        )}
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
      {inspiration.confirm}
    </PhoneModal>
  );
}
