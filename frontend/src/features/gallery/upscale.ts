// Upscale: an image's or video's upscale job on Radiance (`kind: "upscale"`, the upscaler as its
// model, the item as its parent), which keeps the result as the item's hidden copy (`upscaleId`).
// Show Upscale (`mediaSource.ts`) puts that copy in the original's place; the viewer can also
// compare an image with its upscale.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, keys, queries, useCancelJob, useSubmitJob } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { useModelName } from "../generation/composer/models";
import { itemAction } from "./itemActions";
import { shownId } from "./mediaSource";

/** Show Upscale: whether an upscaled item shows its upscale (the default) or its original. */
export const useUpscaleShown = () => useRemembered("upscale-shown", true);

/** `shownId` with the account's Show Upscale. */
export function useShownId(item: Pick<StoreMedia, "id" | "upscaleId">) {
  const [upscaleShown] = useUpscaleShown();
  return shownId(item, upscaleShown);
}

/** The viewer's choices about an upscaled image: show the copy, or compare it with the original. */
export type UpscaleView = {
  shown: boolean;
  setShown: (shown: boolean) => void;
  comparing: boolean;
  setComparing: (comparing: boolean) => void;
};

/** An upscale's long edge named as the composer names sizes: 2048 px reads 2K. */
export const sizeLabel = (edge: number) => (edge % 1024 ? `${edge} px` : `${edge / 1024}K`);

/** The models that upscale, none while Radiance serves none; it fails while Studio cannot reach it. */
export const useUpscaleOptions = (enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/upscale", { signal }),
    queryKey: keys.upscale,
    retry: false,
  }).data;

/** Each image's upscale still queued or running, by the image's ID, which Stop Upscale cancels. */
export function useRunningUpscales() {
  const jobs = useQuery(queries.queueJobs()).data;
  return useMemo(
    () =>
      new Map(
        (jobs ?? [])
          .filter(
            (job) =>
              job.kind === "upscale" &&
              job.parentId !== undefined &&
              ["queued", "running", "cancelling"].includes(job.status),
          )
          .map((job) => [job.parentId!, job]),
      ),
    [jobs],
  );
}

/**
 * Upscale's remembered Size and Model, shared by an item's menu and the selection's;
 * `request` asks for an item with them. Size is 2× (the default) or 4×, or for an image a long
 * side to reach; a video upscales on a model that upscales videos.
 */
function useUpscaleChoices(enabled: boolean, video = false) {
  const options = useUpscaleOptions(enabled);
  const modelName = useModelName();
  const [engineId, setEngine] = useRemembered("upscale-engine", "");
  const [size, setSize] = useRemembered("upscale-size", "2x");
  const engines = (options?.engines ?? []).filter((each) => !video || each.videos);
  const engine = engines.find((each) => each.id === engineId) ?? engines[0];
  const sizes = ["2x", "4x", ...((!video && engine?.targets) || []).map(String)];
  const chosen = sizes.includes(size) ? size : "2x";
  // A plain upscale doubles, Radiance's card default of 4× aside.
  const sizeRequest: Record<string, number> =
    chosen === "2x" ? {} : chosen === "4x" ? { scale: 4 } : { target: Number(chosen) };
  const settings: Action[] = [
    {
      id: "upscale-size",
      label: "Upscale Size",
      choice: {
        value: chosen,
        options: sizes.map((value) => ({
          value,
          label: value.endsWith("x") ? value.replace("x", "×") : sizeLabel(Number(value)),
        })),
        onChange: setSize,
      },
    },
    ...(engines.length > 1
      ? [
          {
            id: "upscale-model",
            label: "Model",
            choice: {
              value: engine!.id,
              options: engines.map((each) => ({ value: each.id, label: modelName(each.id) })),
              onChange: setEngine,
            },
          },
        ]
      : []),
  ];
  return {
    engine,
    /** Nothing can upscale while Radiance serves no model that does, so the whole menu greys out. */
    unavailable: !engines.length,
    settings,
    request: (parentId: number) => ({
      kind: "upscale",
      model: engine!.id,
      parentId,
      request: sizeRequest,
    }),
  };
}

/** The selection's Upscale ▾: its settings, then Upscale queues each image. */
export function useSelectionUpscale(
  images: number[],
  run: (work: () => Promise<unknown>) => void,
  busy: boolean,
): Action | false {
  const choices = useUpscaleChoices(images.length > 0);
  if (!images.length || choices.unavailable) return false;
  return itemAction("upscale", {
    loading: busy,
    menu: [
      choices.settings,
      [
        {
          id: "run-upscale",
          label: "Upscale",
          icon: icons.upscale,
          onClick: () =>
            run(() =>
              Promise.all(
                images.map((id) => api.request("POST /api/jobs", { body: choices.request(id) })),
              ),
            ),
        },
      ],
    ],
  });
}

export function useUpscaleAction(item: StoreMedia, view?: UpscaleView): Action | null {
  const phone = usePhone();
  const video = item.kind === "video";
  const upscalable = (item.kind === "image" || video) && !item.deletedAt;
  const choices = useUpscaleChoices(upscalable, video);
  const running = useRunningUpscales().get(item.id);
  const submit = useSubmitJob();
  const cancel = useCancelJob();
  // A video offers Upscale only while a model upscales videos.
  if (!upscalable || (video && choices.unavailable)) return null;
  const { settings } = choices;
  const copy: Action[] =
    view && item.upscaleId
      ? [
          {
            id: "show-upscale",
            label: "Show Upscale",
            icon: icons.show,
            checked: view.shown,
            onClick: () => view.setShown(!view.shown),
          },
          ...(video
            ? []
            : [
                {
                  id: "compare-upscale",
                  label: "Compare Upscale",
                  icon: phone ? icons.compareStacked : icons.compareSideBySide,
                  checked: view.comparing,
                  onClick: () => view.setComparing(!view.comparing),
                },
              ]),
        ]
      : [];
  const run: Action = running
    ? {
        id: "stop-upscale",
        label: "Stop Upscale",
        icon: icons.stop,
        disabled: running.status === "cancelling" || cancel.isPending,
        onClick: () => cancel.mutate(running.id),
      }
    : {
        id: "run-upscale",
        label: "Upscale",
        icon: icons.upscale,
        disabled: submit.isPending,
        onClick: () => submit.mutate(choices.request(item.id)),
      };
  return itemAction("upscale", {
    disabled: choices.unavailable,
    // Radiance serves no upscaler until its fleet declares one.
    ...(choices.unavailable && { description: "Not available yet" }),
    loading: Boolean(running),
    pressed: Boolean(view?.shown && item.upscaleId),
    menu: [settings, copy, [run]].filter((group) => group.length),
  });
}
