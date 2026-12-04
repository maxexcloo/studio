import { Button, FocusTrap, Input, Stack } from "@mantine/core";
import { useFocusReturn } from "@mantine/hooks";
import { useId, useRef, useState } from "react";

import type { ReferenceAsset } from "../../../../shared/media";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { usePhone } from "../../ui/usePhone";
import { pictureItem, useMediaPreview } from "../gallery/MediaPreview";
import { GalleryChoices } from "../generation/GalleryChoices";
import { UploadTile } from "../generation/Picker";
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

/**
 * A card's images as numbered slots, reordered by drag or each slot's menu, whose Preview shows one
 * full size. An empty slot opens the References sheet's gallery choices in their own popup (tabs,
 * search, Filter ▾ and tiles, Uploads starting with Upload), so the form stays short; a tap fills
 * the chosen slot, else the next empty one, and a chosen image's tile removes it.
 */
export function CardImages({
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
          if (document.activeElement?.hasAttribute("data-stacked-modal-initial-focus"))
            returnPickerFocus();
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
