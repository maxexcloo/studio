import {
  type QueryClient,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";

import type { GalleryFilterValues } from "../../../../shared/gallery-filters";
import type { GallerySort } from "../../../../shared/gallery-sort";
import {
  type SlotMedia,
  guidingRoles,
  profileForRun,
  slotCapacity,
  slotMedia,
} from "../../../../shared/profiles";
import { titleCase } from "../../../../shared/titles";
import { api, post } from "../../api";
import type { GenerationInput, MediaItem, Profile, ReferenceAsset } from "../../types";
import { galleryKey, galleryQuery } from "../gallery/queries";
import { defaultProfile, useDraft, useGeneration } from "./GenerationProvider";
import {
  type SlotLayout,
  addReference,
  referenceDetails,
  referenceGroup,
  referenceGroupAssets,
  referenceGroups,
  referencePatch,
  splitReferenceSlots,
  takesReferences,
} from "./payload";

export const galleryReferenceType = "application/x-studio-gallery-item";
/** What an upload can be (backend/references.ts): an image, or a video placed by its first frame. */
export const uploadTypes = ["image/png", "image/jpeg", "image/webp", "video/mp4", "video/webm"];
export const referenceKey = (asset: ReferenceAsset) => `${asset.slot}:${asset.id}`;

export const referenceAssetQuery = (id: string) =>
  queryOptions({
    queryKey: ["reference-assets", id],
    queryFn: () =>
      api<{ asset: ReferenceAsset }>(`/api/reference-assets/${encodeURIComponent(id)}`).then(
        ({ asset }) => asset,
      ),
    staleTime: Infinity,
  });
export function referenceLabel(asset: ReferenceAsset, index: number, profile?: SlotLayout) {
  const role = profile?.mediaInputs?.find((input) => input.id === asset.slot)?.label;
  return `Reference ${index + 1}${role ? ` · ${role}` : ""}`;
}

export const characterReferenceLabel = (index: number) =>
  index === 0 ? "Primary Reference" : `Alternate Reference ${index}`;

/** Where the next reference goes: a role group's first slot, or one placed reference to replace. */
export interface ReferenceTarget {
  slot: string;
  replace?: string;
}

/** References in slot order, keeping the chosen order within each role. */
export function orderedReferences(references: ReferenceAsset[], profile?: SlotLayout) {
  const groups = referenceGroups(profile);
  const rank = (asset: ReferenceAsset) => {
    const index = groups.findIndex((group) => group.some((slot) => slot.id === asset.slot));
    return index < 0 ? groups.length : index;
  };
  return references
    .map((asset, index) => ({ asset, index, rank: rank(asset) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ asset }) => asset);
}

/**
 * The numbered drop targets: each role's placed references, then one empty cell while it has room.
 * Numbers follow slot order, so an empty cell shows the number its reference will get.
 */
export function referenceCells(references: ReferenceAsset[], profile?: SlotLayout) {
  let number = 0;
  return referenceGroups(profile).map((group) => {
    const assets = referenceGroupAssets(references, group);
    const capacity = slotCapacity(group);
    return {
      slot: group[0].id,
      // Unlabelled slots read by their ID, such as Start or Image.
      label: group[0].label || titleCase(group[0].id),
      // What it guides, where the profile names it: Identity, Pose/Layout or Style.
      guides: Object.hasOwn(guidingRoles, group[0].role || "")
        ? guidingRoles[group[0].role!]
        : undefined,
      required: group.some((input) => input.required),
      capacity,
      assets,
      cells: [
        ...assets.map((asset) => ({ asset, number: ++number })),
        ...(assets.length < capacity ? [{ asset: undefined, number: ++number }] : []),
      ],
    };
  });
}

/** The media a slot takes: a picture, or a Gallery video as a clip or its sound. */
export const targetMedia = (profile?: SlotLayout, slot?: string) =>
  slotMedia(profile?.mediaInputs?.find((input) => input.id === slot));

/**
 * Among the slots taking `media`: a chosen target, else the first role with room, else the only
 * single-reference role (replaced). A chosen slot taking other media has no target.
 */
export function nextReferenceTarget(
  references: ReferenceAsset[],
  profile?: SlotLayout,
  chosen?: ReferenceTarget | null,
  media: SlotMedia = "image",
): ReferenceTarget | null {
  const all = referenceGroups(profile);
  if (chosen && targetMedia(profile, chosen.slot) !== media) return null;
  const groups = all.filter((group) => slotMedia(group[0]) === media);
  const { placed } = splitReferenceSlots(references, all.flat());
  const room = (group: (typeof groups)[number]) =>
    referenceGroupAssets(placed, group).length < slotCapacity(group);
  if (chosen?.replace && placed.some((asset) => referenceKey(asset) === chosen.replace))
    return chosen;
  const group = groups.find((items) => items[0].id === chosen?.slot);
  if (group && (room(group) || slotCapacity(group) === 1)) return { slot: group[0].id };
  const open = groups.find(room);
  if (open) return { slot: open[0].id };
  return groups.length === 1 && slotCapacity(groups[0]) === 1 ? { slot: groups[0][0].id } : null;
}

/** How many more references taking `media` the roles have empty places for. */
export function referenceRoom(
  references: ReferenceAsset[],
  profile?: SlotLayout,
  media: SlotMedia = "image",
) {
  const all = referenceGroups(profile);
  const { placed } = splitReferenceSlots(references, all.flat());
  return all
    .filter((group) => slotMedia(group[0]) === media)
    .reduce(
      (room, group) =>
        room + Math.max(0, slotCapacity(group) - referenceGroupAssets(placed, group).length),
      0,
    );
}

export function placeReference(
  references: ReferenceAsset[],
  asset: ReferenceAsset,
  profile: SlotLayout | undefined,
  target: ReferenceTarget,
) {
  const index = target.replace
    ? references.findIndex((reference) => referenceKey(reference) === target.replace)
    : -1;
  if (index < 0) {
    const added = addReference(references, asset, profile, target.slot);
    return added === references ? references : orderedReferences(added, profile);
  }
  const slot = references[index].slot;
  const group = referenceGroup(profile, slot);
  if (referenceGroupAssets(references, group).some((reference) => reference.id === asset.id))
    return references;
  return references.map((reference, position) =>
    position === index ? { ...asset, slot } : reference,
  );
}

/** Reads and replaces references for an editor's own value, or the shared gallery draft. */
export function useReferenceList({
  value,
  onChange,
  profile: selectedProfile,
  input,
}: {
  value?: ReferenceAsset[];
  onChange?: (references: ReferenceAsset[]) => void;
  profile?: Profile;
  input?: GenerationInput;
} = {}) {
  const { getDraft, setDraft, profile: draftProfile } = useGeneration();
  // References belong to the backend a run with them uses.
  const profile = profileForRun(selectedProfile || draftProfile, true);
  const own = useRef<ReferenceAsset[]>([]);
  if (value) own.current = value;
  function get() {
    const draft = getDraft();
    return orderedReferences(
      onChange
        ? referenceDetails(own.current, input || draft.input, profile)
        : referenceDetails(draft.references, draft.input, profile),
      profile,
    );
  }
  function set(references: ReferenceAsset[]) {
    if (onChange) {
      own.current = references;
      onChange(references);
    } else
      setDraft((previous) => ({
        ...previous,
        references,
        input: {
          ...previous.input,
          ...referencePatch(previous.input, previous.references, references, profile),
        },
      }));
  }
  return { profile, get, set };
}
/** A reference list's slots and value: an editor's or the draft's (useReferenceList), or a card's. */
type ReferenceList = {
  profile?: SlotLayout;
  get: () => ReferenceAsset[];
  set: (references: ReferenceAsset[]) => void;
};

type GalleryReference = Pick<MediaItem, "id" | "type"> & { frame?: number };
const galleryPlacementKey = ["gallery-reference-placement"];
export const composerGalleryPlacement = {
  mutationKey: [...galleryPlacementKey, "composer"],
  exact: true,
};
export const galleryPlacementPendingReason = "Wait for the Gallery reference to finish loading.";

/** A template can finish writing while its references are still being placed. */
export function waitForComposerGalleryPlacement(client: QueryClient) {
  if (!client.isMutating(composerGalleryPlacement)) return;
  const cache = client.getMutationCache();
  return new Promise<void>((resolve, reject) => {
    const unsubscribe = cache.subscribe(({ type, mutation }) => {
      if (
        type !== "updated" ||
        !mutation ||
        !cache.findAll(composerGalleryPlacement).includes(mutation)
      )
        return;
      if (mutation.state.status === "error") {
        unsubscribe();
        reject(
          new Error("A Gallery reference could not be added. Add it again before generating."),
        );
      } else if (!client.isMutating(composerGalleryPlacement)) {
        unsubscribe();
        resolve();
      }
    });
  });
}

/** Taps, drops and pastes fill the chosen target, else the next empty slot. */
export function useReferencePlacement(list: ReferenceList, composer = false) {
  const client = useQueryClient();
  const upload = useMutation({
    mutationKey: ["reference-upload"],
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.append("image", file);
      return (
        await api<{ asset: ReferenceAsset }>("/api/reference-assets/upload", {
          method: "POST",
          body: form,
        })
      ).asset;
    },
    // An upload is a gallery image or video, listed under the Uploads filter.
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: galleryKey });
    },
  });
  // A video gives one frame (`frame` milliseconds in, or its last), or the whole clip in a chosen
  // video or audio slot.
  const gallery = useMutation({
    mutationKey: composer ? composerGalleryPlacement.mutationKey : galleryPlacementKey,
    mutationFn: async ({
      item: { id, type, frame },
      chosen,
      onAdded,
    }: {
      item: GalleryReference;
      chosen?: ReferenceTarget | null;
      onAdded?: (count: number) => void;
    }) => {
      const media = chosen ? targetMedia(latest.current.profile, chosen.slot) : "image";
      const clip = type === "video" && media !== "image";
      const { asset } = await post<{ asset: ReferenceAsset }>(
        "/api/reference-assets/from-gallery",
        {
          galleryItemId: id,
          ...(clip ? { clip } : type === "video" ? { frame: frame ?? "last" } : {}),
        },
      );
      const count = place(asset, chosen, clip ? media : "image");
      if (count !== undefined) onAdded?.(count);
      else if (composer) throw new Error("The draft no longer has room for the Gallery reference.");
    },
  });
  // A gallery reference arrives after a render, perhaps one that moved the draft to another profile.
  const latest = useRef(list);
  latest.current = list;
  function place(asset: ReferenceAsset, chosen?: ReferenceTarget | null, media?: SlotMedia) {
    const { get, profile, set } = latest.current;
    const references = get();
    const target = nextReferenceTarget(references, profile, chosen, media);
    if (!target) return;
    const next = placeReference(references, asset, profile, target);
    if (next === references) return;
    set(next);
    return next.length;
  }
  async function uploadFiles(files: File[], chosen?: ReferenceTarget | null) {
    for (const file of files.filter((file) => uploadTypes.includes(file.type))) {
      if (!nextReferenceTarget(list.get(), list.profile, chosen)) break;
      const asset = await upload.mutateAsync(file).catch(() => undefined);
      if (!asset) break;
      place(asset, chosen);
      chosen = null;
    }
  }
  function addGalleryItem(
    item: GalleryReference,
    chosen?: ReferenceTarget | null,
    onAdded?: (count: number) => void,
  ) {
    gallery.mutate({ item, chosen, onAdded });
  }
  /** Places gallery items one after another while the draft has room; returns those placed. */
  async function addGalleryItems(items: GalleryReference[]) {
    const added: GalleryReference[] = [];
    for (const item of items) {
      const { get, profile } = latest.current;
      if (!referenceRoom(get(), profile)) break;
      try {
        await gallery.mutateAsync({ item });
      } catch {
        // The MutationCache reports it; the rest stay unplaced.
        break;
      }
      added.push(item);
    }
    return added;
  }
  return {
    place,
    uploadFiles,
    addGalleryItem,
    addGalleryItems,
    uploading: upload.isPending,
    adding: gallery.isPending,
  };
}

/** The composer's paste and drop targets fill the gallery draft's next empty slots. */
export function useReferenceFiles() {
  return useReferencePlacement(useReferenceList());
}

/**
 * The composer's model for references: its own where it takes them, else one that does (the
 * account's default first). `choose(count)` selects one with room for `count` more images: the
 * composer's own where it has it, else the first with the most room. `available` is false while no
 * model can.
 */
export function useReferenceModel() {
  const { profile, profiles, models, selectProfile, getDraft } = useGeneration();
  const { kind } = useDraft().input;
  const takes = takesReferences(profile);
  const candidates = [profile, defaultProfile(models.data, kind), ...profiles].filter(
    (candidate): candidate is Profile =>
      candidate?.kind === kind && candidate.ready !== false && takesReferences(candidate),
  );
  return {
    ready: Boolean(profile),
    available: takes || candidates.length > 0,
    choose: (count = 0) => {
      const { references, input } = getDraft();
      const room = (candidate: Profile) => {
        const run = profileForRun(candidate, true);
        return referenceRoom(referenceDetails(references, input, run), run);
      };
      const best = candidates.reduce<Profile | undefined>(
        (chosen, candidate) =>
          !chosen || (room(chosen) < count && room(candidate) > room(chosen)) ? candidate : chosen,
        undefined,
      );
      if (best && best !== profile) selectProfile(best);
    },
  };
}

export function useGalleryReference(itemId?: string) {
  const placement = useReferencePlacement(useReferenceList(), true);
  const pending = useIsMutating({
    ...composerGalleryPlacement,
    predicate: (mutation) =>
      Boolean(
        itemId &&
        (mutation.state.variables as { item: GalleryReference } | undefined)?.item.id === itemId,
      ),
  });
  return {
    mutate: (item: GalleryReference, options?: { onSuccess?: () => void }) =>
      placement.addGalleryItem(item, null, options?.onSuccess),
    addAll: placement.addGalleryItems,
    isPending: itemId ? pending > 0 : placement.adding,
  };
}

/**
 * Finished gallery media to pick from, a page at a time. Uploads are available behind
 * the gallery's Uploads filter. The key and request match the gallery, so pages it
 * already loaded show at once; searching and filtering keep the current tiles until the new ones
 * arrive.
 */
export function useGalleryMedia(
  search: string,
  filters: GalleryFilterValues,
  enabled: boolean,
  sort?: GallerySort,
  kind: "image" | "video" = "image",
) {
  const listing = useInfiniteQuery({
    ...galleryQuery({ search, kind, filters, sort }),
    enabled,
    placeholderData: keepPreviousData,
  });
  const items = (listing.data?.pages.flatMap((page) => page.items) || []).filter(
    (item) => item.type === kind && item.status === "done",
  );
  return { listing, items };
}
