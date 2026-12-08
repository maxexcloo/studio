import { ActionIcon, FileButton, Group, Image, Text, UnstyledButton } from "@mantine/core";
import { Check, type LucideIcon } from "lucide-react";
import { type DragEvent, type ReactNode, use, useEffect, useRef, useState } from "react";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { useTouch } from "../../ui/usePhone";
import { mediaMimes } from "../gallery/mediaMimes";
import { FloatingContext } from "./PickerGrid";

import classes from "./Picker.module.css";

/**
 * Drags just the picture at its shown size: a laid-out copy off screen, since the browser draws
 * an element with its border and rounded corners, and an image at its full intrinsic size.
 */
export function dragPicture(data: DataTransfer, picture: HTMLImageElement) {
  const { width, height } = picture.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.className = classes.ghost;
  ghost.style.width = `${width}px`;
  ghost.style.height = `${height}px`;
  ghost.append(picture.cloneNode());
  document.body.append(ghost);
  data.setDragImage(ghost, width / 2, height / 2);
  requestAnimationFrame(() => ghost.remove());
}

/**
 * One choice. A selected tile fades with a check and clicking it again removes it. Dragging
 * shows only the picture, without the tile's border and corners. A `preview` opens from a corner
 * button or Space; on desktop, with an `image`, hovering that button or Space shows the image larger
 * beside the tile instead, and the button still opens it.
 */
const shownPictures = new Set<string>();

export function PickerTile({
  label,
  selected,
  onToggle,
  disabled = false,
  image,
  mediaOverlay,
  placeholder: Placeholder,
  aspect = "1",
  title,
  detail,
  action,
  drag,
  preview,
  row = false,
}: {
  label: string;
  selected?: boolean;
  onToggle: () => void;
  disabled?: boolean;
  image?: string;
  mediaOverlay?: ReactNode;
  placeholder?: LucideIcon;
  /** The picture's aspect ratio, such as "4 / 3". */
  aspect?: string;
  title?: string;
  detail?: string;
  /** A corner control such as a LoRA's rating or Delete. */
  action?: ReactNode;
  drag?: [type: string, data: string];
  /** The image's `aspect` reserves its size while it loads. */
  preview?: {
    label: string;
    open: () => void;
    image?: { src: string; alt: string; aspect?: string };
  };
  row?: boolean;
}) {
  const floating = use(FloatingContext);
  const root = useRef<HTMLDivElement>(null);
  // A picture shown before, as a tile scrolled back in, never fades in again.
  const [state, setState] = useState<"loaded" | "failed" | undefined>(() =>
    image && shownPictures.has(image) ? "loaded" : undefined,
  );
  const peekable = !useTouch() && Boolean(preview?.image);
  const [peek, setPeek] = useState(false);
  const peekImage = peekable && peek ? preview?.image : undefined;
  useEffect(() => {
    const target = root.current;
    if (!peekImage || !target) return;
    floating.show({ target, peek: peekImage });
    return () => floating.hide(target);
  }, [peekImage, floating]);
  const peekTimer = useRef(0);
  const openedAt = useRef("");
  const hover = (on: boolean) => {
    window.clearTimeout(peekTimer.current);
    if (on) peekTimer.current = window.setTimeout(() => setPeek(true), 400);
    else setPeek(false);
  };
  function dragStart(event: DragEvent<HTMLButtonElement>) {
    if (!drag) return;
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(...drag);
    const picture = event.currentTarget.querySelector("img");
    if (picture?.complete && picture.naturalWidth) dragPicture(event.dataTransfer, picture);
  }
  return (
    <div
      ref={root}
      className={classes.tile}
      role="listitem"
      data-row={row || undefined}
      data-selected={selected || undefined}
    >
      <UnstyledButton
        className={classes.toggle}
        aria-label={label}
        aria-pressed={selected}
        disabled={disabled && !selected}
        onClick={onToggle}
        draggable={!!drag}
        onDragStart={dragStart}
        onKeyDown={(event) => {
          // Escape closes only the image beside the tile, leaving the picker open.
          if (event.key === "Escape" && peek) {
            event.preventDefault();
            event.stopPropagation();
            setPeek(false);
          }
          if (event.key !== " " || !preview) return;
          event.preventDefault();
          if (event.repeat) return;
          if (peekable) setPeek(!peek);
          else preview.open();
        }}
        onBlur={() => setPeek(false)}
        // Space previews rather than toggling, which a button does as the key comes up.
        onKeyUp={(event) => preview && event.key === " " && event.preventDefault()}
      >
        <div className={classes.media} style={{ aspectRatio: aspect }}>
          {Placeholder && <Placeholder size={row ? 18 : 22} aria-hidden />}
          {image && (
            <Image
              className={classes.image}
              src={image}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              data-loaded={state === "loaded" || undefined}
              data-failed={state === "failed" || undefined}
              onLoad={() => {
                shownPictures.add(image);
                setState("loaded");
              }}
              onError={() => setState("failed")}
            />
          )}
          {mediaOverlay}
          <span className={classes.check} aria-hidden>
            <Check size={iconSizes.sm} strokeWidth={3} />
          </span>
        </div>
        {title && (
          <div className={classes.text}>
            <Text size="sm" fw={500} truncate>
              {title}
            </Text>
            {detail && (
              <Text size="xs" c="dimmed" truncate>
                {detail}
              </Text>
            )}
          </div>
        )}
      </UnstyledButton>
      {(action || preview) && (
        <Group className={classes.action} gap="2xs" wrap="nowrap">
          {preview && (
            <ActionIcon
              variant="default"
              aria-label={preview.label}
              // Expanded, a press on it opens the preview rather than only closing the image.
              aria-expanded={peekable ? peek : undefined}
              onMouseEnter={(event) => {
                if (!peek) floating.show({ target: event.currentTarget });
                // The pointer still resting where it opened the preview does not peek as it
                // closes.
                if (peekable && `${event.clientX},${event.clientY}` !== openedAt.current)
                  hover(true);
              }}
              onMouseLeave={(event) => {
                floating.hide(event.currentTarget);
                hover(false);
              }}
              onClick={(event) => {
                openedAt.current = `${event.clientX},${event.clientY}`;
                floating.hide(event.currentTarget);
                hover(false);
                preview.open();
              }}
            >
              <icons.preview />
            </ActionIcon>
          )}
          {action}
        </Group>
      )}
    </div>
  );
}

/** The first tile of a picker's Uploads: chooses image files to upload, named by `label`. */
export function UploadTile({
  label,
  disabled,
  loading,
  onFiles,
}: {
  label: string;
  disabled: boolean;
  loading: boolean;
  onFiles: (files: File[]) => void;
}) {
  return (
    <FileButton accept={mediaMimes.join(",")} multiple onChange={onFiles}>
      {({ onClick }) => (
        <PickerTile
          label={label}
          title="Upload"
          placeholder={icons.upload}
          disabled={disabled || loading}
          onToggle={onClick}
        />
      )}
    </FileButton>
  );
}
