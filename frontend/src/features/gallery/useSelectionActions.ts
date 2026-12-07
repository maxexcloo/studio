import { notifications } from "@mantine/notifications";
// What the gallery selection can do. Only the actions that apply to what is selected show; a
// finished action ends the selection, keeping selected only the items it failed for.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, queries } from "studio-web";
import type { StoreJob, StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { usePhone } from "../../ui/usePhone";
import { useAccess } from "../generation/composer/access";
import { useProfiles } from "../generation/composer/models";
import { useReferenceInput } from "../generation/composer/referenceInput";
import { useOpenComposer } from "../generation/openComposer";
import { useSelectionAnimate } from "./animateMenu";
import { type BulkAction, bulkMedia } from "./bulk";
import { mediaKey, workKey } from "./galleryData";
import { itemAction, itemActionGroups } from "./itemActions";
import { shownId } from "./mediaSource";
import { showUndo } from "./rate";
import { useSelectionUpscale, useUpscaleShown } from "./upscale";
import type { GallerySelection } from "./useGallerySelection";
import { useSelectionPerson } from "./useSelectionPerson";

/** Studio exports and shares up to this many items at once, and compares up to 26 images. */
const exportLimit = 100;
const shareLimit = 20;
const compareLimit = 26;

/** Packs the files, each an upscale while Show Upscale is on. */
async function exportZip(items: StoreMedia[], upscaled: boolean) {
  const zip = await api.request("POST /api/gallery/export", {
    body: { ids: items.map((item) => item.id), upscaled },
  });
  const href = URL.createObjectURL(zip);
  Object.assign(document.createElement("a"), { href, download: "Studio Export.zip" }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

/** Shares the files, each an upscale while Show Upscale is on. */
async function shareFiles(items: StoreMedia[], upscaleShown: boolean) {
  const files = await Promise.all(
    items.map(async (item) => {
      const blob = await (await fetch(`/api/media/${shownId(item, upscaleShown)}/file`)).blob();
      return new File([blob], `Studio ${item.id}.${blob.type.split("/")[1] ?? "bin"}`, {
        type: blob.type,
      });
    }),
  );
  await navigator.share({ files });
}

export function useSelectionActions(selection: GallerySelection, trash: boolean) {
  const phone = usePhone();
  const [confirming, setConfirming] = useState<"delete" | "purge" | null>(null);
  const items = selection.items;
  const [upscaleShown] = useUpscaleShown();
  const jobs = selection.jobs;
  const images = items.filter((item) => item.kind === "image");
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
      const refused = await bulkMedia(
        action,
        items.map((item) => item.id),
      );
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
  const recreate = (model?: string) =>
    run.mutate(async () => {
      await api.request("POST /api/media/recreate", {
        body: { ids: images.map((item) => item.id), ...(model && { model }) },
      });
    });
  const access = useAccess();
  const navigate = useNavigate();
  const compare = () =>
    !tooMany(compareLimit) &&
    run.mutate(async () => {
      const { id } = await api.request("POST /api/plugins/compare/comparisons", {
        body: { mediaIds: images.map((item) => item.id), prompt: "" },
      });
      void navigate(`/compare/${id}`);
    });
  const references = useReferenceInput();
  const openComposer = useOpenComposer();
  const placeReferences = () =>
    run.mutate(async () => {
      for (const image of images) references.addGallery({ id: image.id, type: "image" });
      openComposer("image", { returnToSource: true });
    });
  const tooMany = (limit: number) => {
    if (items.length <= limit) return false;
    notifications.show({ message: `Choose up to ${limit} items at a time.` });
    return true;
  };
  const download = () => !tooMany(exportLimit) && run.mutate(() => exportZip(items, upscaleShown));
  const share = () => !tooMany(shareLimit) && run.mutate(() => shareFiles(items, upscaleShown));
  const rate = (rating: "dislike" | "like") => {
    const all = items.every((item) => item.verdict === rating);
    const was = new Map(items.map((item) => [item.id, item.verdict]));
    bulk(all ? "neutral" : rating, () => {
      if (all || rating !== "dislike") return;
      // Undo gives each item back the rating it had.
      showUndo(items.length === 1 ? "Disliked" : `${items.length} disliked`, () => {
        for (const verdict of ["like", "neutral"] as const) {
          const back = items.filter((item) => was.get(item.id) === verdict).map((item) => item.id);
          if (back.length) void bulkMedia(verdict, back);
        }
      });
    });
  };
  const collections = useQuery(queries.collections()).data ?? [];
  const [naming, setNaming] = useState(false);
  const ids = items.map((item) => item.id);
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
  const canShare = phone && "share" in navigator && items.length > 0;
  const person = useSelectionPerson(selection, images);
  const actions: (Action | false)[] = trash
    ? [
        items.length > 0 &&
          itemAction("restore", { disabled: busy, onClick: () => bulk("restore") }),
        items.length > 0 &&
          itemAction("delete", { disabled: busy, onClick: () => setConfirming("purge") }),
      ]
    : [
        retryable.length > 0 && itemAction("retry", { disabled: busy, onClick: retry }),
        stoppable.length > 0 && itemAction("stop", { disabled: busy, onClick: stop }),
        animate,
        upscale,
        images.length > 0 &&
          itemAction("recreate", {
            loading: busy,
            menu: [
              [
                {
                  id: "recreate-same",
                  label: "Recreate",
                  icon: icons.recreate,
                  onClick: () => recreate(),
                },
                ...(access.compare && images.length > 1
                  ? [{ id: "compare", label: "Compare", icon: icons.compare, onClick: compare }]
                  : []),
              ],
              profiles
                .filter((profile) => profile.kind === "image" && profile.group !== "Unavailable")
                .map((profile) => ({
                  id: `recreate-on:${profile.id}`,
                  label: `Recreate On ${profile.name}`,
                  onClick: () => recreate(profile.id),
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
        items.length > 0 &&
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
        items.length > 0 &&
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
        items.length > 0 &&
          itemAction("like", {
            pressed: items.every((item) => item.verdict === "like"),
            disabled: busy,
            onClick: () => rate("like"),
          }),
        items.length > 0 &&
          itemAction("dislike", {
            pressed: items.every((item) => item.verdict === "dislike"),
            disabled: busy,
            onClick: () => rate("dislike"),
          }),
        items.length > 0 &&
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
    deletable: items.length,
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
