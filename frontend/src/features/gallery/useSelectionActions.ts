import { notifications } from "@mantine/notifications";
// What the gallery selection can do. Only the actions that apply to what is selected show; a
// finished action ends the selection, keeping selected only the items it failed for.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, queries } from "studio-web";
import type { StoreJob } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { plural } from "../../ui/plural";
import { usePhone } from "../../ui/usePhone";
import { useAccess } from "../generation/composer/access";
import { useProfiles } from "../generation/composer/models";
import { useReferenceInput } from "../generation/composer/referenceInput";
import { useOpenComposer } from "../generation/openComposer";
import { useSelectionAnimate } from "./animateMenu";
import {
  type BulkAction,
  bulkMedia,
  canRecreate,
  exportZip,
  recreateLimit,
  recreateOnCompared,
  shareFiles,
} from "./bulk";
import { mediaKey, workKey } from "./galleryData";
import { itemAction, itemActionGroups } from "./itemActions";
import { showUndo } from "./rate";
import { useSelectionUpscale, useUpscaleShown } from "./upscale";
import type { GallerySelection } from "./useGallerySelection";
import { useSelectionPerson } from "./useSelectionPerson";

/** Studio exports and shares up to this many items at once, and compares up to 26 images. */
const exportLimit = 100;
const shareLimit = 20;
const compareLimit = 26;

export function useSelectionActions(selection: GallerySelection, trash: boolean) {
  const phone = usePhone();
  const [confirming, setConfirming] = useState<"delete" | "purge" | null>(null);
  const { ids, items, jobs } = selection;
  const [upscaleShown] = useUpscaleShown();
  // Select All selects items not loaded yet, known by ID alone.
  const loaded = new Map(items.map((item) => [item.id, item]));
  const images = selection.kind === "image" ? ids : [];
  const recreatable = images.filter((id) => canRecreate(loaded.get(id)));
  const retryable = jobs.filter((job) => job.status === "failed" && job.retryable);
  const stoppable = jobs.filter((job) => job.status === "queued" || job.status === "running");
  /** Ends the selection unless the selection moved on meanwhile; keeps the failures selected. */
  const settle = (failed: string[] = []) => {
    if (failed.length) selection.retain(failed);
    else selection.end();
  };
  const run = useMutation({
    mutationFn: async (work: () => Promise<string[] | void>) => settle((await work()) ?? []),
    onError: (error) => failure(error),
  });
  const bulk = (action: BulkAction, then?: (refused: number[]) => void) =>
    run.mutate(async () => {
      const refused = await bulkMedia(action, ids);
      then?.(refused);
      return refused.map(mediaKey);
    });
  const retry = () =>
    run.mutate(async () => {
      const outcomes = await Promise.allSettled(
        retryable.map((job) =>
          api.request("POST /api/jobs/{id}/retry", { params: { id: String(job.id) } }),
        ),
      );
      const failed = retryable.filter((_, index) => outcomes[index].status === "rejected");
      const reason = outcomes.find((outcome) => outcome.status === "rejected");
      if (reason) failure(reason.reason);
      return failed.map((job: StoreJob) => workKey(job.id, 0));
    });
  const stop = () =>
    run.mutate(async () => {
      await api.request("POST /api/queue/cancel", {
        body: { ids: stoppable.map((job) => job.id) },
      });
    });
  const { profiles } = useProfiles();
  /** Recreates what it can, up to the limit, and the rest stay selected; uploads are left out. */
  const recreate = (model?: string) =>
    run.mutate(async () => {
      const batch = recreatable.slice(0, recreateLimit);
      const { skipped } = await api.request("POST /api/media/recreate", {
        body: { ids: batch, ...(model && { model }) },
      });
      const left = images.length - recreatable.length + (skipped?.length ?? 0);
      if (left)
        notifications.show({ message: `Left out ${plural(left, "upload")} with no prompt.` });
      return recreatable.slice(recreateLimit).map(mediaKey);
    });
  const access = useAccess();
  const navigate = useNavigate();
  const recreateOn = (model: string) =>
    run.mutate(async () => {
      const { last, left } = await recreateOnCompared(images, loaded, model);
      if (last !== undefined) void navigate(`/compare/${last}`);
      return left.map(mediaKey);
    });
  const compare = () =>
    !tooMany(compareLimit) &&
    run.mutate(async () => {
      const { id } = await api.request("POST /api/plugins/compare/comparisons", {
        body: { mediaIds: images, prompt: "" },
      });
      void navigate(`/compare/${id}`);
    });
  const references = useReferenceInput();
  const openComposer = useOpenComposer();
  const placeReferences = () =>
    run.mutate(async () => {
      for (const id of images) references.addGallery({ id, type: "image" });
      openComposer("image", { returnToSource: true });
    });
  const tooMany = (limit: number) => {
    if (ids.length <= limit) return false;
    notifications.show({ message: `Choose up to ${limit} items at a time.` });
    return true;
  };
  const download = () => !tooMany(exportLimit) && run.mutate(() => exportZip(ids, upscaleShown));
  const share = () => !tooMany(shareLimit) && run.mutate(() => shareFiles(items, upscaleShown));
  const rated = (rating: "dislike" | "like") =>
    ids.length === items.length && items.every((item) => item.verdict === rating);
  const rate = (rating: "dislike" | "like") => {
    const all = rated(rating);
    bulk(all ? "neutral" : rating, () => {
      if (all || rating !== "dislike") return;
      // Undo gives each item back the rating it had, unrated where it wasn't loaded.
      showUndo(ids.length === 1 ? "Disliked" : `${ids.length} disliked`, () => {
        for (const verdict of ["like", "neutral"] as const) {
          const back = ids.filter((id) => (loaded.get(id)?.verdict ?? "neutral") === verdict);
          if (back.length) void bulkMedia(verdict, back);
        }
      });
    });
  };
  const collections = useQuery(queries.collections()).data ?? [];
  const [naming, setNaming] = useState(false);
  const addTo = (collection: string) =>
    run.mutate(async () => {
      await api.request("POST /api/gallery/collections/{collection}/media", {
        body: { ids },
        params: { collection },
      });
    });
  const create = useMutation({
    meta: { inlineError: true },
    mutationFn: (name: string) =>
      api.request("POST /api/gallery/collections", { body: { mediaIds: ids, name } }),
    onSuccess: () => {
      setNaming(false);
      settle();
    },
  });
  const busy = run.isPending;
  const queue = (work: () => Promise<unknown>) => run.mutate(async () => void (await work()));
  const animate = useSelectionAnimate(images, queue, busy);
  const upscale = useSelectionUpscale(images, queue, busy);
  const canShare = phone && "share" in navigator && ids.length > 0;
  const person = useSelectionPerson(selection, images);
  const actions: (Action | false)[] = trash
    ? [
        ids.length > 0 && itemAction("restore", { disabled: busy, onClick: () => bulk("restore") }),
        ids.length > 0 &&
          itemAction("delete", { disabled: busy, onClick: () => setConfirming("purge") }),
      ]
    : [
        retryable.length > 0 && itemAction("retry", { disabled: busy, onClick: retry }),
        stoppable.length > 0 && itemAction("stop", { disabled: busy, onClick: stop }),
        animate,
        upscale,
        (recreatable.length > 0 || (access.compare && images.length > 1)) &&
          itemAction("recreate", {
            loading: busy,
            menu: [
              [
                ...(recreatable.length
                  ? [
                      {
                        id: "recreate-same",
                        label: "Recreate",
                        icon: icons.recreate,
                        onClick: () => recreate(),
                      },
                    ]
                  : []),
                ...(access.compare && images.length > 1
                  ? [{ id: "compare", label: "Compare", icon: icons.compare, onClick: compare }]
                  : []),
              ],
              profiles
                .filter(
                  (profile) =>
                    recreatable.length &&
                    profile.kind === "image" &&
                    profile.group !== "Unavailable",
                )
                .map((profile) => ({
                  id: `recreate-on:${profile.id}`,
                  label: `Recreate On ${profile.name}`,
                  onClick: () => (access.compare ? recreateOn(profile.id) : recreate(profile.id)),
                })),
            ],
          }),
        images.length > 0 &&
          itemAction("edit", {
            label: "Reference in Composer",
            icon: icons.reference,
            disabled: busy,
            onClick: placeReferences,
          }),
        person.action,
        ids.length > 0 &&
          (canShare
            ? itemAction("share", {
                loading: busy,
                menu: [
                  [
                    { id: "download", label: "Download", icon: icons.download, onClick: download },
                    { id: "share-files", label: "Share", icon: icons.share, onClick: share },
                  ],
                ],
              })
            : itemAction("share", {
                label: "Download",
                icon: icons.download,
                disabled: busy,
                onClick: download,
              })),
        ids.length > 0 &&
          itemAction("collection", {
            loading: busy,
            menu: [
              collections.map((collection) => ({
                id: `collection:${collection.id}`,
                label: collection.name,
                onClick: () => addTo(collection.id),
              })),
              [
                {
                  id: "new-collection",
                  label: "New Collection…",
                  icon: icons.add,
                  onClick: () => setNaming(true),
                },
              ],
            ],
          }),
        ids.length > 0 &&
          itemAction("like", {
            pressed: rated("like"),
            disabled: busy,
            onClick: () => rate("like"),
          }),
        ids.length > 0 &&
          itemAction("dislike", {
            pressed: rated("dislike"),
            disabled: busy,
            onClick: () => rate("dislike"),
          }),
        ids.length > 0 &&
          itemAction("delete", { disabled: busy, onClick: () => setConfirming("delete") }),
      ];
  return {
    groups: itemActionGroups(actions),
    busy,
    confirming,
    askDelete: () => setConfirming(trash ? "purge" : "delete"),
    closeConfirm: () => setConfirming(null),
    confirm: () => {
      const action = confirming === "purge" ? "purge" : "trash";
      setConfirming(null);
      bulk(action);
    },
    deletable: ids.length,
    /** Save Person's dialog, holding the images. */
    person: person.dialog,
    /** New Collection's dialog, holding the selection. */
    naming: {
      opened: naming,
      pending: create.isPending,
      error: create.error?.message,
      taken: (name: string) =>
        collections.some(
          (collection) => collection.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
        ),
      create: (name: string) => create.mutate(name),
      close: () => {
        setNaming(false);
        create.reset();
      },
    },
  };
}
