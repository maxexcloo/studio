// Upscale: an image's upscale job on the sidecar beside Radiance (`kind: "upscale"`, the engine as
// its model, the image as its parent), which keeps the result as the image's hidden copy
// (`upscaleId`). The viewer can show that copy in place of the original or compare the two.
import { useQuery } from "@tanstack/react-query";
import { api, queries, useCancelJob, useSubmitJob } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { itemAction } from "./itemActions";

/** The viewer's choices about an upscaled image: show the copy, or compare it with the original. */
export type UpscaleView = {
  shown: boolean;
  setShown: (shown: boolean) => void;
  comparing: boolean;
  setComparing: (comparing: boolean) => void;
};

const qualityLabel = (quality: string) => quality[0]!.toUpperCase() + quality.slice(1);

/** What the sidecar offers; it fails while Studio has no sidecar or cannot reach it. */
export const useUpscaleOptions = (enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/upscale", { signal }),
    queryKey: ["upscale"],
    retry: false,
  }).data;

/** The item's upscale still queued or running, which Stop Upscale cancels. */
function useRunningUpscale(item: StoreMedia) {
  return useQuery(queries.queueJobs()).data?.find(
    (job) =>
      job.kind === "upscale" &&
      job.parentId === item.id &&
      ["queued", "running", "cancelling"].includes(job.status),
  );
}

export function useUpscaleAction(item: StoreMedia, view?: UpscaleView): Action | null {
  const phone = usePhone();
  const image = item.kind === "image" && !item.deletedAt;
  const options = useUpscaleOptions(image);
  const running = useRunningUpscale(item);
  const submit = useSubmitJob();
  const cancel = useCancelJob();
  const [engineId, setEngine] = useRemembered("upscale-engine", "");
  const [quality, setQuality] = useRemembered("upscale-quality", "");
  const [target, setTarget] = useRemembered("upscale-target", 0);
  if (!image) return null;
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
          label: value ? `${value} px` : "Auto",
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
        onClick: () =>
          submit.mutate({
            kind: "upscale",
            model: engine!.id,
            parentId: item.id,
            request: {
              ...(chosenQuality && { quality: chosenQuality }),
              ...(target && { target }),
            },
          }),
      };
  return itemAction("upscale", {
    // Without a sidecar nothing can upscale, so the whole menu greys out.
    disabled: !engines.length,
    loading: Boolean(running),
    pressed: Boolean(view?.shown && item.upscaleId),
    menu: [settings, copy, [run]].filter((group) => group.length),
  });
}
