import { ActionIcon, FileButton, Tooltip, UnstyledButton } from "@mantine/core";
import { useState } from "react";

import { icons } from "../../ui/icons";
import { useTouch } from "../../ui/usePhone";
import { ViewerFrame } from "../gallery/lazyMedia";
import type { Picture } from "../gallery/ViewerPicture";
import { mediaDisplay, mediaFile, mediaThumb } from "../generation/composer/referenceMedia";

import classes from "./ChatImages.module.css";

const picture = (id: number): Picture => ({
  id: String(id),
  type: "image",
  url: mediaFile(id),
  displayUrl: mediaDisplay(id),
  thumbnailUrl: mediaThumb(id),
});

/**
 * A message's images as thumbnails, each opening the viewer over them; with `onRemove` (the
 * composer's attachments) each also has ✕.
 */
export function ChatImageStrip({
  ids,
  label,
  mine,
  onRemove,
}: {
  ids: number[];
  label: string;
  mine?: boolean;
  onRemove?: (id: number) => void;
}) {
  const [viewing, setViewing] = useState<string>();
  const pictures = ids.map(picture);
  const current = pictures.find(({ id }) => id === viewing);
  return (
    <div role="group" aria-label={label} className={classes.strip} data-mine={mine || undefined}>
      {ids.map((id, index) => (
        <div key={id} className={classes.image}>
          <UnstyledButton
            aria-label={`Open Image ${index + 1}`}
            className={classes.open}
            onClick={() => setViewing(String(id))}
          >
            <img src={mediaThumb(id)} alt="" loading="lazy" />
          </UnstyledButton>
          {onRemove && (
            <Tooltip label="Remove">
              <ActionIcon
                variant="default"
                size={24}
                aria-label={`Remove Image ${index + 1}`}
                className={classes.remove}
                onClick={() => onRemove(id)}
              >
                <icons.clear size={14} />
              </ActionIcon>
            </Tooltip>
          )}
        </div>
      ))}
      {current && (
        <ViewerFrame
          bare
          item={current}
          items={pictures}
          navigate={(next) => setViewing(next.id)}
          close={() => setViewing(undefined)}
        />
      )}
    </div>
  );
}

/** The composer's picker for images to send. */
// Text files by type, with the extensions browsers type as nothing or as binary.
const textTypes =
  "text/*,application/json,application/xml,application/x-yaml,.md,.json,.jsonl,.yaml,.yml,.toml,.csv,.tsv,.log,.go,.ts,.tsx,.py,.sh,.sql";

/** Attaches text files, and images where `images` allows them. */
export function AttachFiles({
  images,
  disabled,
  onFiles,
}: {
  images: boolean;
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const touch = useTouch();
  return (
    <FileButton
      accept={images ? `image/*,${textTypes}` : textTypes}
      multiple
      disabled={disabled}
      onChange={onFiles}
    >
      {(props) => (
        <Tooltip label="Attach Files" disabled={touch}>
          <ActionIcon
            {...props}
            aria-label="Attach Files"
            variant="subtle"
            color="gray"
            size={36}
            radius="xl"
            disabled={disabled}
          >
            <icons.attach size={18} />
          </ActionIcon>
        </Tooltip>
      )}
    </FileButton>
  );
}
