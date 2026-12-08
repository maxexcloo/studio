import { ActionIcon, Button, Group, Image, Input, Stack, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { emptyFilters } from "../gallery/galleryState";
import { type ReferenceBrowsing, ReferenceChoices } from "../generation/composer/ReferenceChoices";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { UploadTile } from "../generation/PickerTile";

/** A person keeps up to twelve images (internal/plugins/library/entries.go). */
export const maxImages = 12;

/** Images of a person: thumbnails with Remove, and Choose Images from the gallery or uploads. */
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
      <Group gap="xs" mt={4}>
        {ids.map((id, index) => (
          <Stack key={id} gap={2} align="center">
            <Image
              src={mediaThumb(id)}
              alt={`Image ${index + 1}`}
              w={72}
              h={72}
              radius="sm"
              fit="cover"
            />
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label={`Remove Image ${index + 1}`}
              onClick={() => onChange(ids.filter((each) => each !== id))}
            >
              <icons.delete size={14} />
            </ActionIcon>
          </Stack>
        ))}
        <Button
          variant="default"
          leftSection={<icons.reference size={16} />}
          onClick={() => setChoosing(true)}
        >
          Choose Images
        </Button>
      </Group>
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
