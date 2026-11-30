import {
  Anchor,
  AspectRatio,
  Badge,
  Box,
  Button,
  Card,
  FocusTrap,
  Group,
  Image,
  Input,
  Modal,
  Paper,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
  getDefaultZIndex,
} from "@mantine/core";
import { useFocusReturn } from "@mantine/hooks";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";

import {
  type CardKind,
  type CharacterView,
  cardKinds,
  characterViewLabels,
  maxCardDescription,
  maxCardName,
} from "../../../../shared/characters";
import { post } from "../../api";
import type { ReferenceAsset } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { usePhone } from "../../ui/usePhone";
import { pictureItem, useMediaPreview } from "../gallery/MediaPreview";
import { chipProps } from "../generation/chip";
import { GalleryChoices } from "../generation/GalleryChoices";
import { defaultProfile, modelsQuery } from "../generation/GenerationProvider";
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
import { CardIdeas, useCardIdeas } from "./CardIdeas";
import { useGenerateReferences } from "./queries";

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
      <Modal
        id={id}
        stackId={id}
        opened={opened}
        onClose={closeWhenTop(id, onClose)}
        title={shown?.title}
        fullScreen={phone}
        returnFocus={false}
        onExitTransitionEnd={returnFocus}
        zIndex={phone ? undefined : getDefaultZIndex("overlay")}
      >
        <FocusTrap.InitialFocus data-card-initial-focus />
        {shown?.children}
      </Modal>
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

/**
 * Every card's fields, one column sharing its edges: Name and Description, each with ideas written
 * from the images (CardIdeas), and Images, so Character, Outfit and Scene stay alike.
 */
export function CardFields({
  kind,
  name,
  onName,
  description,
  onDescription,
  hint,
  placeholder,
  max,
  note,
  images,
  onImages,
}: {
  kind: CardKind;
  name: string;
  onName: (name: string) => void;
  description: string;
  onDescription: (description: string) => void;
  /** What the description should hold, in a line. */
  hint: string;
  placeholder: string;
  max: number;
  /** What the images are for, in a line. */
  note: string;
  images: ReferenceAsset[];
  onImages: (images: ReferenceAsset[]) => void;
}) {
  const assistant = useCardAssistant();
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
          assistant.vision &&
          images.length > 0 && (
            <CardIdeas kind={kind} field="name" images={images} value={name} onChange={onName} />
          )
        }
        rightSectionWidth="auto"
        rightSectionPointerEvents="all"
      />
      <CardDescription
        kind={kind}
        name={name}
        images={images}
        value={description}
        onChange={onDescription}
        label={kind === "characters" ? "Visual Description" : undefined}
        hint={hint}
        placeholder={placeholder}
      />
      <CardImages kind={kind} max={max} note={note} value={images} onChange={onImages} />
    </>
  );
}

/**
 * A card's Description, whose AI menu improves the typed text and, from `images` the text model
 * reads, suggests others (useCardIdeas).
 */
export function CardDescription({
  label = "Description",
  hint,
  placeholder,
  images,
  ...props
}: Omit<Parameters<typeof useCardIdeas>[0], "field"> & {
  label?: string;
  hint?: string;
  placeholder?: string;
}) {
  const assistant = useCardAssistant();
  const ideas = useCardIdeas({
    ...props,
    images: assistant.vision ? images : [],
    field: "description",
  });
  return (
    <>
      <TextBox
        label={label}
        description={hint}
        placeholder={placeholder}
        autosize
        minRows={2}
        maxLength={maxCardDescription}
        value={props.value}
        onChange={props.onChange}
        tools={assistant.text ? [ideas.action] : []}
        busy={ideas.busy}
        below={ideas.below}
      />
      {ideas.error && (
        <Text size="xs" c="red">
          {ideas.error}
        </Text>
      )}
      {ideas.dialog}
    </>
  );
}

/**
 * Generate References, a card editor's footer action that adds content: saves the card as typed and
 * opens Compare on candidates drawn from its description, whose pick joins its images
 * (useGenerateReferences). `onDone` closes the editor first.
 */
export function useReferenceAction(
  kind: CardKind,
  id: string | undefined,
  fields: () => Parameters<ReturnType<typeof useGenerateReferences>["mutate"]>[0],
  onDone: () => void,
) {
  const generate = useGenerateReferences(kind, id);
  // Without an image model to draw them, Generate References greys out.
  const drawable = Boolean(defaultProfile(useQuery(modelsQuery).data, "image"));
  const navigate = useNavigate();
  const { name, description, referenceIds, views } = fields();
  const { max } = cardKinds[kind].images;
  // A full character has no room for the pick; a one-image card's pick replaces its image.
  const full = max > 1 && referenceIds.length >= max;
  return {
    button: (view?: CharacterView, unavailable = false) => (
      <Button
        variant="default"
        leftSection={view ? undefined : <icons.compare size={16} />}
        aria-label={view ? `Generate ${characterViewLabels[view]}` : undefined}
        disabled={
          generate.isPending ||
          !drawable ||
          !name.trim() ||
          !description.trim() ||
          unavailable ||
          (full && (!view || !views?.[view]))
        }
        onClick={() =>
          generate.mutate(
            { ...fields(), ...(view ? { view } : {}) },
            {
              onSuccess: (comparison) => {
                onDone();
                void navigate(`/compare/${encodeURIComponent(comparison)}`);
              },
            },
          )
        }
      >
        {view ? "Generate" : "Generate References"}
      </Button>
    ),
    error: generate.error,
  };
}

/** A card's thumbnails, each opening them all full size from itself. */
export function CardThumbnails({
  label,
  images,
  views = false,
}: {
  /** Names the row, such as Mara's Sheet. */
  label: string;
  images: { key: string; src: string; thumbnailUrl?: string; alt: string }[];
  /** A sheet's views, in their own shapes rather than squares. */
  views?: boolean;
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
            w={views ? "auto" : 56}
            fit={views ? "contain" : "cover"}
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
  candidates,
  menu,
  onUse,
  selection,
  children,
}: {
  name: string;
  images: ReferenceAsset[];
  /** The comparison of its Generate References candidates, linked while it has no image. */
  candidates?: string;
  menu: ReactNode;
  onUse?: () => void;
  selection?: ReactNode;
  children: ReactNode;
}) {
  const preview = useMediaPreview();
  const [cover] = images;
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
              <Image
                src={cover.thumbnailUrl || cover.url}
                alt={name}
                h="100%"
                fit="cover"
                style={{ objectPosition: "top" }}
                fallbackSrc=""
              />
            </UnstyledButton>
          </AspectRatio>
          <Box pos="absolute" top={8} right={8}>
            {selection ? (
              <Paper p={4} radius="sm" withBorder>
                {selection}
              </Paper>
            ) : (
              menu
            )}
          </Box>
        </Card.Section>
      ) : null}
      <Stack gap={4} mt={cover ? "sm" : 0}>
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          {onUse ? (
            <Anchor
              component="button"
              type="button"
              size="sm"
              fw={500}
              ta="left"
              aria-label={`Use ${name} in Composer`}
              onClick={onUse}
            >
              {name}
            </Anchor>
          ) : (
            <Text size="sm" fw={500}>
              {name}
            </Text>
          )}
          {!cover && (selection || menu)}
        </Group>
        {!cover && candidates && (
          <Anchor component={Link} to={`/compare/${encodeURIComponent(candidates)}`} size="sm">
            Pick a Reference
          </Anchor>
        )}
        {children}
      </Stack>
      {preview.element}
    </Card>
  );
}

/**
 * Whether the account's text model writes (`text`, for Improve) and reads a card's images
 * (`vision`, for its ideas and Rate Images).
 */
function useCardAssistant() {
  const { data } = useQuery(assistantQuery);
  return { text: Boolean(data?.available), vision: Boolean(data?.available && data.vision) };
}

type Rating = { rating: number; note: string };

/**
 * A card's images as numbered slots, reordered by drag or each slot's menu, whose Preview shows one
 * full size. An empty slot opens the References sheet's gallery choices in their own popup (tabs,
 * search, Filter ▾ and tiles, Uploads starting with Upload), so the form stays short; a tap fills
 * the chosen slot, else the next empty one, and a chosen image's tile removes it. Rate Images
 * scores each as the kind's reference.
 */
function CardImages({
  kind,
  max,
  note,
  value,
  onChange,
}: {
  kind: CardKind;
  max: number;
  note: string;
  value: ReferenceAsset[];
  onChange: (images: ReferenceAsset[]) => void;
}) {
  const phone = usePhone();
  const layout = { mediaInputs: [{ id: "image", label: max > 1 ? "Images" : "Image", max }] };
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
  const assistant = useCardAssistant();
  const preview = useMediaPreview();
  // Each image's rating, by its asset id, from the last Rate Images.
  const [ratings, setRatings] = useState<Record<string, Rating>>({});
  const rate = useMutation({
    mutationFn: (assets: ReferenceAsset[]) =>
      post<{ ratings: Rating[] }>("/api/assistant/cards/rate", {
        kind,
        assetIds: assets.map((asset) => asset.id),
      }),
    onSuccess: ({ ratings: scored }, assets) =>
      setRatings(Object.fromEntries(assets.map((asset, index) => [asset.id, scored[index]]))),
  });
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
  const character = kind === "characters";
  const rated = character ? [] : images.filter((asset) => ratings[asset.id]);
  const noun = character ? "References" : max > 1 ? "Images" : "Image";
  return (
    <Input.Wrapper
      size="md"
      component="section"
      aria-label={noun}
      label={noun}
      labelElement="div"
      description={max > 1 ? `${images.length} of ${max}. ${note}` : note}
    >
      <Stack gap="xs" mt={6}>
        <ReferenceSlots
          references={images}
          profile={layout}
          // Only a slot chosen to fill or replace stands out; the next empty one is plain.
          target={chosen}
          caption={false}
          primaryFirst={character}
          emptyLabel={character ? "Add Reference" : `Add ${noun}`}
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
                  name: character ? characterReferenceLabel(index) : `${noun} ${index + 1}`,
                }),
              ),
              images.indexOf(asset),
            )
          }
        />
        {!character && assistant.vision && images.length > 0 && (
          <Group gap="xs">
            <Button
              {...chipProps}
              leftSection={<icons.assistant size={15} />}
              loading={rate.isPending}
              onClick={() => rate.mutate(images)}
            >
              Rate {noun}
            </Button>
          </Group>
        )}
        {rate.error && (
          <Text size="xs" c="red">
            {rate.error.message}
          </Text>
        )}
        {rated.length > 0 && (
          <Stack gap={6} aria-label="Image Ratings">
            {rated.map((asset) => {
              const { rating, note: why } = ratings[asset.id];
              return (
                <Group key={asset.id} gap="xs" wrap="nowrap" align="flex-start">
                  <Text size="xs" fw={500} style={{ flexShrink: 0 }}>
                    {`${noun.replace(/s$/, "")} ${images.indexOf(asset) + 1}`}
                  </Text>
                  <Badge
                    color={rating >= 4 ? "green" : rating >= 3 ? "yellow" : "red"}
                    style={{ flexShrink: 0 }}
                  >
                    {rating}/5
                  </Badge>
                  <Text size="xs" c="dimmed">
                    {why}
                  </Text>
                </Group>
              );
            })}
          </Stack>
        )}
      </Stack>
      {preview.element}
      <Modal
        id={pickerId}
        stackId={pickerId}
        opened={picking}
        onClose={closeWhenTop(pickerId, () => {
          setPicking(false);
          setChosen(null);
        })}
        title="Add Images"
        size="xl"
        fullScreen={phone}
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
      </Modal>
    </Input.Wrapper>
  );
}
