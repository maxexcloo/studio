import {
  AspectRatio,
  Box,
  Button,
  Card,
  FocusTrap,
  Group,
  Image,
  Input,
  Modal,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
  getDefaultZIndex,
} from "@mantine/core";
import { useFocusReturn } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";

import { maxCardDescription, maxCardName } from "../../../../shared/characters";
import type { ReferenceAsset } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { usePhone } from "../../ui/usePhone";
import { pictureItem, useMediaPreview } from "../gallery/MediaPreview";
import { GalleryChoices } from "../generation/GalleryChoices";
import { UploadTile } from "../generation/Picker";
import { assistantQuery } from "../generation/PromptAssistant";
import {
  type ReferenceTarget,
  characterReferenceLabel,
  galleryReferenceType,
  nextReferenceTarget,
  referenceKey,
  useReferencePlacement,
} from "../generation/references";
import { ReferenceSlots, referenceCellType } from "../generation/ReferenceSlots";
import { useReferenceBrowser } from "../generation/useReferenceBrowser";
import { CardIdeas } from "./CardIdeas";

/**
 * A card's editor: a dialog, full screen on phones, whose body scrolls. Above the desktop
 * References popover; phones stack sheets in order, under the text editor.
 */
export function CardDialog({
  opened,
  title,
  onClose,
  children,
}: {
  opened: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const phone = usePhone();
  const id = useId();
  const returnFocus = useFocusReturn({ opened, shouldReturnFocus: false });
  // Callers clear the card their contents read as they close.
  const shown = useLastWhileClosing(opened ? { title, children } : null);
  return (
    <Modal.Stack>
      <PhoneModal
        id={id}
        stackId={id}
        opened={opened}
        onClose={closeWhenTop(id, onClose)}
        title={shown?.title}
        returnFocus={false}
        onExitTransitionEnd={returnFocus}
        zIndex={phone ? undefined : getDefaultZIndex("overlay")}
      >
        <FocusTrap.InitialFocus data-card-initial-focus />
        {shown?.children}
      </PhoneModal>
    </Modal.Stack>
  );
}

/** A card form: a column filling its `CardDialog`. */
export function CardForm({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
  return (
    <Stack
      component="form"
      flex={1}
      mih={0}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </Stack>
  );
}

/** A character's fields: Name, with ideas written from the images (CardIdeas), Description and Images. */
export function CardFields({
  name,
  onName,
  description,
  onDescription,
  max,
  images,
  onImages,
}: {
  name: string;
  onName: (name: string) => void;
  description: string;
  onDescription: (description: string) => void;
  max: number;
  images: ReferenceAsset[];
  onImages: (images: ReferenceAsset[]) => void;
}) {
  const { data } = useQuery(assistantQuery);
  return (
    <>
      <TextInput
        label="Name"
        required
        maxLength={maxCardName}
        data-autofocus
        value={name}
        onChange={(event) => onName(event.currentTarget.value)}
        rightSection={
          data?.available &&
          data.vision &&
          images.length > 0 && <CardIdeas images={images} value={name} onChange={onName} />
        }
        rightSectionWidth="auto"
        rightSectionPointerEvents="all"
      />
      <TextBox
        label="Visual Description"
        description="Describe lasting features such as build, hair and skin."
        placeholder="Red hair, freckles, scar over left eye"
        autosize
        minRows={2}
        maxLength={maxCardDescription}
        value={description}
        onChange={onDescription}
      />
      <CardImages max={max} value={images} onChange={onImages} />
    </>
  );
}

/** A card's thumbnails, each opening them all full size from itself. */
export function CardThumbnails({
  label,
  images,
}: {
  /** Names the row, such as a proposal's evidence. */
  label: string;
  images: { key: string; src: string; thumbnailUrl?: string; alt: string }[];
}) {
  const preview = useMediaPreview();
  return (
    <Group gap={6} role="group" aria-label={label}>
      {images.map((image, index) => (
        <UnstyledButton
          key={image.key}
          aria-label={`Preview ${image.alt}`}
          style={{ flexShrink: 0 }}
          onClick={() =>
            preview.open(
              images.map((image) =>
                pictureItem({
                  id: image.key,
                  url: image.src,
                  thumbnailUrl: image.thumbnailUrl,
                  name: image.alt,
                }),
              ),
              index,
            )
          }
        >
          <Image
            src={image.thumbnailUrl || image.src}
            alt={image.alt}
            h={56}
            w={56}
            fit="cover"
            radius="md"
            fallbackSrc=""
          />
        </UnstyledButton>
      ))}
      {preview.element}
    </Group>
  );
}

/**
 * A card in its Library grid: its first image as the cover, opening every image full size, its ⋯
 * menu over the corner, then its name and `children` (description, details). A card without
 * images shows its name beside the menu.
 */
export function LibraryCard({
  name,
  images,
  menu,
  children,
}: {
  name: string;
  images: ReferenceAsset[];
  menu: ReactNode;
  children: ReactNode;
}) {
  const preview = useMediaPreview();
  const [cover] = images;
  const coverImage = cover && (
    <Image
      src={cover.thumbnailUrl || cover.url}
      alt={name}
      h="100%"
      fit="cover"
      style={{ objectPosition: "top" }}
      fallbackSrc=""
    />
  );
  return (
    <Card withBorder padding="sm" role="listitem" aria-label={name}>
      {cover ? (
        <Card.Section pos="relative">
          <AspectRatio ratio={1}>
            <UnstyledButton
              aria-label={`Preview ${name}`}
              onClick={() =>
                preview.open(
                  images.map((asset, index) =>
                    pictureItem({
                      ...asset,
                      url: asset.url || asset.thumbnailUrl,
                      name: `${name} ${index + 1}`,
                    }),
                  ),
                )
              }
            >
              {coverImage}
            </UnstyledButton>
          </AspectRatio>
          <Box pos="absolute" top={8} right={8}>
            {menu}
          </Box>
        </Card.Section>
      ) : null}
      <Stack gap={4} mt={cover ? "sm" : 0}>
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Text size="sm" fw={500}>
            {name}
          </Text>
          {!cover && menu}
        </Group>
        {children}
      </Stack>
      {preview.element}
    </Card>
  );
}

/**
 * A card's images as numbered slots, reordered by drag or each slot's menu, whose Preview shows one
 * full size. An empty slot opens the References sheet's gallery choices in their own popup (tabs,
 * search, Filter ▾ and tiles, Uploads starting with Upload), so the form stays short; a tap fills
 * the chosen slot, else the next empty one, and a chosen image's tile removes it.
 */
function CardImages({
  max,
  value,
  onChange,
}: {
  max: number;
  value: ReferenceAsset[];
  onChange: (images: ReferenceAsset[]) => void;
}) {
  const phone = usePhone();
  const noun = "References";
  const imageName = characterReferenceLabel;
  const layout = { mediaInputs: [{ id: "image", label: noun, max }] };
  const images = value.map((asset) =>
    asset.slot === "image" ? asset : { ...asset, slot: "image" },
  );
  // Uploads and gallery images place once they are saved, into the images as they are by then.
  const latest = useRef(images);
  latest.current = images;
  const set = (next: ReferenceAsset[]) => {
    latest.current = next;
    onChange(next);
  };
  const placement = useReferencePlacement({ profile: layout, get: () => latest.current, set });
  const browser = useReferenceBrowser();
  const [chosen, setChosen] = useState<ReferenceTarget | null>(null);
  const [picking, setPicking] = useState(false);
  const pickerId = useId();
  const returnPickerFocus = useFocusReturn({ opened: picking, shouldReturnFocus: false });
  const target = nextReferenceTarget(images, layout, chosen);
  const preview = useMediaPreview();
  function drop(data: DataTransfer, into: ReferenceTarget) {
    const cell = data.getData(referenceCellType);
    const gallery = data.getData(galleryReferenceType);
    if (cell && into.replace && cell !== into.replace) {
      // One role, so a slot dropped on another swaps places with it.
      const keys = images.map(referenceKey);
      const [from, to] = [keys.indexOf(cell), keys.indexOf(into.replace)];
      const next = [...images];
      [next[from], next[to]] = [next[to], next[from]];
      set(next);
    } else if (gallery) placement.addGalleryItem(JSON.parse(gallery), into);
    else if (data.files.length) void placement.uploadFiles([...data.files], into);
    setChosen(null);
  }
  const uploadTile = (
    <UploadTile
      label="Upload Image"
      disabled={!target}
      loading={placement.uploading}
      onFiles={(files) => {
        void placement.uploadFiles(files, chosen);
        setChosen(null);
      }}
    />
  );
  return (
    <Input.Wrapper
      size="md"
      component="section"
      aria-label={noun}
      label={noun}
      labelElement="div"
      description={`${images.length} of ${max}. The primary reference is picked first.`}
    >
      <Stack gap="xs" mt={6}>
        <ReferenceSlots
          references={images}
          profile={layout}
          // Only a slot chosen to fill or replace stands out; the next empty one is plain.
          target={chosen}
          caption={false}
          primaryFirst
          emptyLabel="Add Reference"
          onChoose={(next) => {
            setChosen(next);
            // Choosing an empty slot, or one to replace, picks its image.
            if (next) setPicking(true);
          }}
          onChange={(next) => {
            set(next);
            setChosen(null);
          }}
          onDrop={drop}
          onView={(asset) =>
            preview.open(
              images.map((each, index) =>
                pictureItem({
                  ...each,
                  url: each.url || each.thumbnailUrl,
                  name: imageName(index),
                }),
              ),
              images.indexOf(asset),
            )
          }
        />
      </Stack>
      {preview.element}
      <PhoneModal
        id={pickerId}
        stackId={pickerId}
        opened={picking}
        onClose={closeWhenTop(pickerId, () => {
          setPicking(false);
          setChosen(null);
        })}
        title="Choose References"
        size="xl"
        returnFocus={false}
        onExitTransitionEnd={() => {
          // The editor's reactivated trap lands on its initial focus. Leave later focus alone.
          if (document.activeElement?.hasAttribute("data-card-initial-focus")) returnPickerFocus();
        }}
        styles={{
          content: { display: "flex", flexDirection: "column" },
          body: {
            display: "flex",
            flexDirection: "column",
            flex: 1,
            minHeight: 0,
            gap: "var(--mantine-spacing-sm)",
          },
        }}
      >
        {phone && <FocusTrap.InitialFocus />}
        <Stack gap="xs" flex={1} mih={0} h={phone ? undefined : "min(70dvh, 640px)"}>
          <GalleryChoices
            label="Images"
            browser={browser}
            enabled={picking}
            uploadTile={uploadTile}
            tile={(item, name) => {
              const selected = images.some((asset) => asset.galleryItemId === item.id);
              const removes = selected && !chosen?.replace;
              return {
                label: `${removes ? "Remove" : "Add"} image: ${name}`,
                selected,
                disabled: (!target && !removes) || placement.adding,
                onToggle: () => {
                  if (removes) set(images.filter((asset) => asset.galleryItemId !== item.id));
                  else placement.addGalleryItem(item, chosen);
                  setChosen(null);
                },
              };
            }}
          />
        </Stack>
        <DialogFooter>
          <Button
            onClick={() => {
              setPicking(false);
              setChosen(null);
            }}
          >
            Done
          </Button>
        </DialogFooter>
      </PhoneModal>
    </Input.Wrapper>
  );
}
