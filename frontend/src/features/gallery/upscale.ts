// Upscale: an image's upscale job on the sidecar beside Radiance (`kind: "upscale"`, the engine as
// its model, the image as its parent), which keeps the result as the image's hidden copy
// (`upscaleId`). Show Upscale (`mediaSource.ts`) puts that copy in the original's place; the viewer
// can also compare the two.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, queries, useCancelJob, useSubmitJob } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { itemAction } from "./itemActions";
import { shownId } from "./mediaSource";

/** Show Upscale: whether an upscaled image shows its upscale (the default) or its original. */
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

const qualityLabel = (quality: string) => quality[0]!.toUpperCase() + quality.slice(1);

/** What the sidecar offers; it fails while Studio has no sidecar or cannot reach it. */
/** An upscale's long edge named as the composer names sizes: 2048 px reads 2K. */
export const sizeLabel = (edge: number) => (edge % 1024 ? `${edge} px` : `${edge / 1024}K`);

export const useUpscaleOptions = (enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/upscale", { signal }),
    queryKey: ["upscale"],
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
 * Upscale's remembered Quality, Size and Model, shared by an item's menu and the selection's;
 * `request` asks for an image with them.
 */
function useUpscaleChoices(enabled: boolean) {
  const options = useUpscaleOptions(enabled);
  const [engineId, setEngine] = useRemembered("upscale-engine", "");
  const [quality, setQuality] = useRemembered("upscale-quality", "");
  const [target, setTarget] = useRemembered("upscale-target", 0);
  const engines = options?.engines ?? [];
  const engine = engines.find((each) => each.id === engineId) ?? engines[0];
  const qualities = engine?.qualities ?? [];
  const chosenQuality = qualities.includes(quality) ? quality : undefined;
  const settings: Action[] = [
    ...(qualities.length
      ? [
          {
            id: "upscale-quality",
            label: "Upscale Quality",
            choice: {
              value: chosenQuality ?? "",
              options: [
                { value: "", label: "Default" },
                ...qualities.map((each) => ({ value: each, label: qualityLabel(each) })),
              ],
              onChange: setQuality,
            },
          },
        ]
      : []),
    {
      id: "upscale-size",
      label: "Upscale Size",
      choice: {
        value: String(target),
        options: [0, ...(options?.targets ?? [])].map((value) => ({
          value: String(value),
          label: value ? sizeLabel(value) : "Auto",
        })),
        onChange: (value) => setTarget(Number(value)),
      },
    },
    ...(engines.length > 1
      ? [
          {
            id: "upscale-model",
            label: "Model",
            choice: {
              value: engine!.id,
              // "Kandinsky ImageSR 2.0" reads Kandinsky, so the choices fit the menu.
              options: engines.map((each) => ({
                value: each.id,
                label: each.label.split(" ")[0]!,
              })),
              onChange: setEngine,
            },
          },
        ]
      : []),
  ];
  return {
    engine,
    /** Nothing can upscale without a sidecar, so the whole menu greys out. */
    unavailable: !engines.length,
    settings,
    request: (parentId: number) => ({
      kind: "upscale",
      model: engine!.id,
      parentId,
      request: { ...(chosenQuality && { quality: chosenQuality }), ...(target && { target }) },
    }),
  };
}

/** The selection's Upscale ▾: its settings, then Upscale queues each image. */
export function useSelectionUpscale(
  images: StoreMedia[],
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
          disabled: !choices.engine?.ready,
          onClick: () =>
            run(() =>
              Promise.all(
                images.map((image) =>
                  api.request("POST /api/jobs", { body: choices.request(image.id) }),
                ),
              ),
            ),
        },
      ],
    ],
  });
}

export function useUpscaleAction(item: StoreMedia, view?: UpscaleView): Action | null {
  const phone = usePhone();
  const image = item.kind === "image" && !item.deletedAt;
  const choices = useUpscaleChoices(image);
  const running = useRunningUpscales().get(item.id);
  const submit = useSubmitJob();
  const cancel = useCancelJob();
  if (!image) return null;
  const { engine, settings } = choices;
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
          {
            id: "compare-upscale",
            label: "Compare Upscale",
            icon: phone ? icons.compareStacked : icons.compareSideBySide,
            checked: view.comparing,
            onClick: () => view.setComparing(!view.comparing),
          },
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
        disabled: !engine?.ready || submit.isPending,
        onClick: () => submit.mutate(choices.request(item.id)),
      };
  return itemAction("upscale", {
    disabled: choices.unavailable,
    loading: Boolean(running),
    pressed: Boolean(view?.shown && item.upscaleId),
    menu: [settings, copy, [run]].filter((group) => group.length),
  });
}
