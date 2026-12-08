import { ActionIcon, Button, Group, Image, Input, Stack, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { OrderedItems } from "../../ui/OrderedItems";
import { PhoneModal } from "../../ui/PhoneModal";
import { emptyFilters } from "../gallery/galleryState";
import { type ReferenceBrowsing, ReferenceChoices } from "../generation/composer/ReferenceChoices";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { UploadTile } from "../generation/PickerTile";

/** A person keeps up to twelve images (internal/plugins/library/entries.go). */
export const maxImages = 12;

const imageName = (index: number) => (index ? `Image ${index + 1}` : "Cover");

/**
 * Images of a person in order, dragged or moved earlier and later, each with Remove, and Choose
 * Images from the gallery or uploads.
 */
export function PersonImages({
  ids,
  onChange,
}: {
  ids: number[];
  onChange: (ids: number[]) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  return (
    <Input.Wrapper
      label="Images"
      description={`${ids.length} of ${maxImages}. The first is the cover and is picked first.`}
    >
      <Stack gap="xs" mt={4} align="flex-start">
        <OrderedItems
          kind="references"
          items={ids}
          identity={String}
          label={(id) => imageName(ids.indexOf(id))}
          onChange={onChange}
        >
          {(id, index) => (
            <Group gap="xs" wrap="nowrap">
              <Image
                src={mediaThumb(id)}
                alt={imageName(index)}
                w={72}
                h={72}
                radius="sm"
                fit="cover"
              />
              <Text size="sm" flex={1}>
                {imageName(index)}
              </Text>
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label={`Remove ${imageName(index)}`}
                onClick={() => onChange(ids.filter((each) => each !== id))}
              >
                <icons.delete size={16} />
              </ActionIcon>
            </Group>
          )}
        </OrderedItems>
        <Button
          variant="default"
          leftSection={<icons.reference size={16} />}
          onClick={() => setChoosing(true)}
        >
          Choose Images
        </Button>
      </Stack>
      {choosing && <ChooseImages ids={ids} onChange={onChange} close={() => setChoosing(false)} />}
    </Input.Wrapper>
  );
}

function ChooseImages({
  ids,
  onChange,
  close,
}: {
  ids: number[];
  onChange: (ids: number[]) => void;
  close: () => void;
}) {
  const [browsing, setBrowsing] = useState<Omit<ReferenceBrowsing, "scroll">>({
    filters: emptyFilters,
    query: "",
    tab: "gallery",
  });
  const scroll = useRef(0);
  const [, setLayer] = useState(false);
  const full = ids.length >= maxImages;
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      let next = ids;
      for (const file of files.slice(0, maxImages - ids.length)) {
        const form = new FormData();
        form.append("file", file, file.name || "person.png");
        const [saved] =
          (await api.request("POST /api/reference-assets/upload", { body: form })) ?? [];
        if (saved) next = [...next, saved.id];
      }
      onChange(next);
    },
  });
  return (
    <PhoneModal opened onClose={close} title="Choose Images" size="xl">
      <Stack gap="sm" h="min(70dvh, 640px)">
        <Text size="xs" c="dimmed">
          {full
            ? `${maxImages} images chosen. Remove one to add another.`
            : `${ids.length} of ${maxImages} chosen.`}
        </Text>
        <ReferenceChoices
          browsing={{ ...browsing, scroll }}
          onBrowse={(patch) => setBrowsing((last) => ({ ...last, ...patch }))}
          enabled
          onLayer={setLayer}
          uploadTile={
            <UploadTile
              label="Upload Image"
              disabled={full}
              loading={upload.isPending}
              onFiles={(files) => upload.mutate(files)}
            />
          }
          tile={(item, name) => {
            const selected = ids.includes(item.id);
            return {
              disabled: !selected && full,
              label: `${selected ? "Remove" : "Add"} image: ${name}`,
              onToggle: () =>
                onChange(selected ? ids.filter((id) => id !== item.id) : [...ids, item.id]),
              selected,
            };
          }}
        />
      </Stack>
      <DialogFooter>
        <Button onClick={close}>Done</Button>
      </DialogFooter>
    </PhoneModal>
  );
}
