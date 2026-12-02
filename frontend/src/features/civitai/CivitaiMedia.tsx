import { Alert, Anchor, Button, Group, Stack, Text } from "@mantine/core";

import { type CivitaiPage, civitaiCreator, civitaiSiteUrl } from "../../../../shared/civitai";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { useFlash } from "../../ui/useFlash";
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
  const recreate = () => {
    if (!item.recipe) return;
    const profileId = draftForKind(kind).input.profileId;
    inspiration.load(
      { id: `civitai:${item.id}`, name: `Civitai ${item.id}`, type: kind, ...item.recipe },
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
          <Button disabled={!item.recipe} onClick={recreate}>
            Recreate
          </Button>
        </DialogFooter>
      </Stack>
      {inspiration.confirm}
    </PhoneModal>
  );
}
