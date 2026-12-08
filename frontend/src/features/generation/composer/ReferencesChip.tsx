import { Button, ScrollArea, Stack, Text } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { type ClipboardEvent, type DragEvent, memo, useRef, useState } from "react";

import { iconSizes } from "../../../theme";
import { ChipPopup, PopupHeading } from "../../../ui/ChipPopup";
import { icons } from "../../../ui/icons";
import { usePhone } from "../../../ui/usePhone";
import { emptyFilters } from "../../gallery/galleryState";
import { chipProps } from "../chip";
import { ChipContent, StackCount, usePickerChoices } from "../Picker";
import { UploadTile } from "../PickerTile";
import { type Reference, setDraft, useDraft } from "./draft";
import { useComposerProfile } from "./profile";
import { type ReferenceBrowsing, ReferenceChoices } from "./ReferenceChoices";
import { galleryReferenceType, useReferenceInput } from "./referenceInput";
import { mediaThumb, referenceName, useReferencePreview } from "./referenceMedia";
import { type ReferenceTarget, ReferenceSlots, referenceCellType } from "./ReferenceSlots";
import { NotUsed } from "./ReferenceUnused";
import { nextRole, placeReferences, referenceSlots, slotCapacity } from "./slots";
import { VideoMode } from "./VideoMode";

/**
 * The References chip: the gallery's and uploaded pictures to choose from beside the model's slots
 * (desktop), or the slots with a nested Add sheet (phones). A video model that takes frames or
 * reference pictures chooses between them first. References the model can't place stay as Not Used.
 */
export const ReferencesChip = memo(function ReferencesChip() {
  const phone = usePhone();
  const { profile } = useComposerProfile();
  const references = useDraft((draft) => draft.references);
  const videoMode = useDraft((draft) => draft.videoMode);
  const input = useReferenceInput();
  const preview = useReferencePreview();
  const [opened, setOpened] = useState(false);
  const [layer, setLayer] = useState(false);
  const [target, setTarget] = useState<ReferenceTarget | null>(null);
  const [browsing, setBrowsing] = useState({
    filters: emptyFilters,
    query: "",
    tab: "gallery" as ReferenceBrowsing["tab"],
  });
  const scroll = useRef(0);
  const slots = referenceSlots(profile, videoMode);
  const { placed, unused } = placeReferences(references, slots);
  const capacity = slotCapacity(slots);
  const [adding, setAdding] = usePickerChoices(phone && opened, !references.length);
  if (!slots.length && !references.length) return null;
  const set = (next: Reference[]) => setDraft((draft) => ({ ...draft, references: next }));
  const role = target?.role ?? nextRole(placed, slots);
  // A model taking one picture closes the picker once it is picked; phones go back to the stack
  // once a pick fills the chosen slot or the last free one.
  const settle = () => {
    const count = placed.length + (target?.replace ? 0 : 1);
    if (capacity === 1) setOpened(false);
    else if (target || count >= capacity) setAdding(false);
    setTarget(null);
  };
  /** A pick for the chosen slot replaces what is there, else fills the next free place. */
  const pickFor = (id: number, into = target) => {
    if (into?.replace) {
      set(references.map((each) => (each === into.replace ? { id, role: into.role } : each)));
      return true;
    }
    return input.place(id, into?.role);
  };
  function dropData(data: DataTransfer, into: ReferenceTarget | null = target) {
    const cell = data.getData(referenceCellType);
    const gallery = data.getData(galleryReferenceType);
    if (data.files.length && !cell && !gallery)
      return input.uploadFiles([...data.files], into?.role);
    if (gallery && !cell) return input.addGalleryItem(gallery, into?.role);
    // A placed reference moves onto another cell: swapping within a role, or taking the other's place.
    const moved = references.find((each) => `${each.role}:${each.id}` === cell);
    if (!moved || !into) return;
    const swapWith = into.replace;
    set(
      references.map((each) =>
        each === moved
          ? { id: moved.id, role: into.role }
          : each === swapWith
            ? { id: swapWith.id, role: moved.role }
            : each,
      ),
    );
  }
  const fileProps = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (event.defaultPrevented || !event.dataTransfer.files.length) return;
      event.preventDefault();
      dropData(event.dataTransfer);
    },
    onPaste: (event: ClipboardEvent<HTMLElement>) => {
      if (event.defaultPrevented || !event.clipboardData.files.length) return;
      event.preventDefault();
      input.uploadFiles([...event.clipboardData.files], target?.role);
    },
  };
  const count = capacity > 0 && (
    <StackCount active={placed.length} capacity={capacity} noun="References" />
  );
  const mode = <VideoMode />;
  const stackContent = (
    <Stack component="section" aria-label="Reference Stack" gap="sm" {...fileProps}>
      {mode}
      {slots.length > 0 && (
        <ReferenceSlots
          references={placed}
          slots={slots}
          target={target}
          onChoose={(next) => {
            setTarget(next);
            if (phone) setAdding(true);
          }}
          onChange={(next) => {
            set([...next, ...unused]);
            setTarget(null);
          }}
          onDrop={dropData}
          onView={(reference) => preview.show(references, reference)}
        />
      )}
      <NotUsed
        unused={unused}
        references={references}
        onView={(reference) => preview.show(references, reference)}
        onRemove={(reference) => set(references.filter((each) => each !== reference))}
      />
      {preview.element}
    </Stack>
  );
  const stack = phone ? (
    stackContent
  ) : (
    <>
      <PopupHeading title="Stack" detail={count} />
      <ScrollArea flex={1}>{stackContent}</ScrollArea>
    </>
  );
  const uploadTile = (
    <UploadTile
      label="Upload Reference"
      disabled={!role}
      loading={input.uploading}
      onFiles={(files) => input.uploadFiles(files, target?.role)}
    />
  );
  const choices = (
    <Stack
      component="section"
      aria-label="Reference Choices"
      aria-busy={input.adding || input.uploading || undefined}
      gap="sm"
      flex={phone ? 1 : undefined}
      mih={0}
      h={phone ? undefined : "var(--studio-picker-height)"}
      {...fileProps}
    >
      <ReferenceChoices
        browsing={{ ...browsing, scroll }}
        onBrowse={(patch) => setBrowsing((last) => ({ ...last, ...patch }))}
        enabled={opened}
        onLayer={setLayer}
        uploadTile={uploadTile}
        notice={
          !role && (
            <Text size="xs" c="dimmed">
              {slots.length
                ? "All slots are filled. Choose a reference to replace it, or a selected image to remove it."
                : "This model doesn't take references."}
            </Text>
          )
        }
        tile={(item, name) => {
          const selected = placed.some((each) => each.id === item.id);
          // A selected picture removes on a second tap, except into a chosen slot, so one picture
          // can still play several roles.
          const removes = selected && !target;
          return {
            disabled: (!role && !target?.replace) || input.adding,
            label: `${removes ? "Remove" : "Use"} reference: ${name}`,
            onToggle: () => {
              if (removes) {
                set(references.filter((each) => each.id !== item.id));
                setTarget(null);
              } else if (pickFor(item.id)) settle();
            },
            selected,
          };
        }}
      />
    </Stack>
  );
  const warn = unused.length > 0;
  const trigger = (
    <Button
      {...chipProps}
      aria-label="Choose References"
      aria-expanded={opened}
      color={warn ? "yellow" : undefined}
      variant={warn ? "outline" : chipProps.variant}
      rightSection={<ChevronDown size={iconSizes.sm} />}
      onClick={() => setOpened(!opened)}
    >
      <ChipContent
        label="References"
        icon={icons.reference}
        items={placed.map((reference) => ({
          key: `${reference.role}:${reference.id}`,
          label: referenceName(reference, placed),
          src: mediaThumb(reference.id),
        }))}
      />
    </Button>
  );
  const clear = {
    clearDisabled: !references.length,
    onClear: () => {
      set([]);
      setTarget(null);
    },
  };
  if (phone)
    return (
      <ChipPopup
        title="References"
        opened={opened}
        onOpenedChange={setOpened}
        trap={!layer && !adding && !preview.opened}
        covered={layer || preview.opened}
        target={trigger}
        detail={count}
        {...clear}
        leading={
          <ChipPopup
            title="Add References"
            opened={opened && adding}
            onOpenedChange={(next) => {
              setAdding(next);
              if (!next) setTarget(null);
            }}
            trap={!layer}
            covered={layer}
            target={
              <Button
                variant="default"
                aria-label="Add References"
                aria-expanded={opened && adding}
                onClick={() => setAdding(true)}
              >
                Add
              </Button>
            }
          >
            {choices}
          </ChipPopup>
        }
      >
        {stack}
      </ChipPopup>
    );
  return (
    <ChipPopup
      title="References"
      wide
      opened={opened}
      onOpenedChange={setOpened}
      trap={!layer && !preview.opened}
      target={trigger}
      aside={stack}
      {...clear}
    >
      {choices}
    </ChipPopup>
  );
});
