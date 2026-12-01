import { Loader } from "@mantine/core";
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";

import { titleCase } from "../../../../shared/titles";
import {
  type UpscaleEngine,
  type UpscaleKind,
  type UpscaleQuality,
  type UpscaleRequest,
  type UpscaleResponse,
  type UpscaleStatus,
  upscaleEngines,
  upscaleQualities,
} from "../../../../shared/upscale";
import { api, post } from "../../api";
import type { MediaItem } from "../../types";
import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { usePhone } from "../../ui/usePhone";
import { useIsAdmin } from "../auth/AccountGate";
import { modelsQuery } from "../generation/GenerationProvider";
import { queueQuery } from "../generation/Queue";
import { downloadsQuery } from "../library/queries";
import { useActionSetting } from "../settings/accountPreferences";
import { itemAction } from "./itemActions";
import { galleryKey } from "./queries";
import { useItemMutation } from "./useItemMutation";

const upscaleStatusQuery = (quality: UpscaleQuality, kind: UpscaleKind, engine: UpscaleEngine) =>
  queryOptions({
    queryKey: ["upscale-status", quality, kind, engine],
    queryFn: () =>
      api<UpscaleStatus>(`/api/upscale/status?quality=${quality}&kind=${kind}&engine=${engine}`),
  });

export const upscaling = (item: MediaItem) =>
  ["queued", "running"].includes(item.upscale?.status || "");
/** Upscale's icon while it runs, the size of the icon it replaces so the control keeps its width. */
const Running = (({ size }: { size?: number }) => <Loader size={size} />) as unknown as LucideIcon;
/**
 * Stop for an upscale queued or running on a finished item: it cancels the upscale's queue job, and
 * the item keeps its original, marked Upscale Cancelled in Details.
 */
export function useStopUpscale(item: MediaItem) {
  const cache = useQueryClient();
  const cancel = useItemMutation(item.id, "stop-upscale", {
    mutationFn: (jobId: string) => post(`/api/queue/${encodeURIComponent(jobId)}/cancel`),
    onSuccess: () =>
      void Promise.all(
        [galleryKey, queueQuery.queryKey].map((queryKey) => cache.invalidateQueries({ queryKey })),
      ),
  });
  const jobId = upscaling(item) ? item.upscale?.jobId : undefined;
  return jobId ? { isPending: cancel.isPending, stop: () => cancel.mutate(jobId) } : null;
}
/**
 * Upscale's menu runs with its remembered settings: quality (Balanced until chosen), size (Automatic
 * until chosen, and only a size the worker offers) and Face Detail (off until chosen, and only where
 * the worker can run it). `status` says whether the worker can run it at that quality.
 */
/** Loads what Upscale's menu needs, so a tile's menu opens with it already in place. */
export function useWarmUpscale() {
  const [image] = useActionSetting("upscale-engine-image");
  const [video] = useActionSetting("upscale-engine-video");
  const [quality] = useActionSetting("upscale-quality");
  const available = useQuery({
    ...modelsQuery,
    select: (models) => models.backends?.upscale.available,
  }).data;
  const enabled = available !== false;
  useQuery({ ...upscaleStatusQuery(quality, "image", image), enabled });
  useQuery({ ...upscaleStatusQuery(quality, "video", video), enabled });
}

function useQuickUpscale(item: MediaItem, enabled: boolean) {
  const kind = item.type === "video" ? "video" : "image";
  const [engineChoice, setEngine] = useActionSetting(`upscale-engine-${kind}`);
  const [quality, setQuality] = useActionSetting("upscale-quality");
  const [size, setSize] = useActionSetting("upscale-size");
  const [face, setFace] = useActionSetting("upscale-face-detail");
  const cache = useQueryClient();
  const availability = useQuery({
    ...modelsQuery,
    enabled,
    select: (models) => models.backends?.upscale.available,
  });
  const workerAvailable = enabled && availability.data !== false;
  // The menu keeps its settings in place while another quality's status loads.
  const status = useQuery({
    ...upscaleStatusQuery(quality, kind, engineChoice),
    enabled: workerAvailable,
    placeholderData: keepPreviousData,
  });
  const engine = status.data?.engine;
  const available =
    workerAvailable &&
    status.isSuccess &&
    (status.data.ready || (status.data.engines?.length ?? 0) > 1);
  const canQueue =
    available && status.data?.ready && !status.isPlaceholderData && !status.isFetching;
  const target = status.data?.targets.some((target) => target === size) ? size : 0;
  const queue = useItemMutation(item.id, "upscale", {
    mutationFn: (request: Omit<UpscaleRequest, "galleryItemId">) =>
      post<UpscaleResponse>("/api/upscale", {
        galleryItemId: item.id,
        ...request,
      } satisfies UpscaleRequest),
    onSuccess: () =>
      void Promise.all(
        [galleryKey, queueQuery.queryKey].map((queryKey) => cache.invalidateQueries({ queryKey })),
      ),
  });
  const detector = status.data?.faceDetail;
  const faceAvailable =
    item.type === "image" &&
    (engine ?? "seedvr2") === "seedvr2" &&
    Boolean(detector?.nodesInstalled && detector.detectors.length);
  const faceDetail = face && faceAvailable;
  // An administrator can fetch the catalogue's face detector from here; Library › Imports shows it.
  const admin = useIsAdmin();
  const faceDownload = useMutation({
    mutationFn: (id: string) => post("/api/models/downloads", { id }),
    onSuccess: () => void cache.invalidateQueries({ queryKey: downloadsQuery.queryKey }),
  });
  const download = admin && detector?.nodesInstalled ? detector.download : undefined;
  const downloadFaceDetector = download && {
    label: download.label,
    pending: faceDownload.isPending,
    run: () => faceDownload.mutate(download.id),
  };
  const request = {
    ...(engine && { engine }),
    quality: status.data?.quality ?? quality,
    target,
    faceDetail,
  };
  return {
    queue,
    status,
    request,
    engine: engine ?? "seedvr2",
    setEngine,
    available,
    canQueue,
    quality,
    setQuality,
    target,
    setTarget: setSize,
    faceAvailable,
    downloadFaceDetector,
    faceDetail,
    setFaceDetail: setFace,
    run: () => queue.mutate(request),
  };
}
/**
 * Upscale for a selection: each image runs with Upscale's remembered settings, as its own menu
 * would run it, read for the first. `settings` are the menu's, for the selection's own Upscale menu.
 */
export function useUpscaleMany(items: MediaItem[]) {
  const quick = useQuickUpscale(
    items[0] ?? ({ id: "", type: "image" } as MediaItem),
    items.length > 0,
  );
  const cache = useQueryClient();
  const mutation = useMutation({
    // Each item on its own, so one that fails leaves the rest queued; it reports the ones that failed.
    mutationFn: async () => {
      const outcomes = await Promise.allSettled(
        items.map((item) =>
          post<UpscaleResponse>("/api/upscale", {
            galleryItemId: item.id,
            ...quick.request,
          } satisfies UpscaleRequest),
        ),
      );
      const failed = items.filter((_item, index) => outcomes[index].status === "rejected");
      const rejected = outcomes.find((outcome) => outcome.status === "rejected");
      return { failed: failed.map((item) => item.id), error: rejected?.reason as unknown };
    },
    onSettled: () =>
      void Promise.all(
        [galleryKey, queueQuery.queryKey].map((queryKey) => cache.invalidateQueries({ queryKey })),
      ),
  });
  return {
    ...mutation,
    available: quick.available,
    canQueue: quick.canQueue,
    settings: upscaleSettings(quick, true),
  };
}
/** Upscale's remembered settings as menu options: Quality, Size and Face Detail (images). */
function upscaleSettings(quick: ReturnType<typeof useQuickUpscale>, image: boolean): Action[] {
  const status = quick.status.data;
  const engines = status?.engines || [];
  return [
    ...(engines.length > 1
      ? [
          {
            id: "upscale-engine",
            label: "Upscale Model",
            icon: icons.upscale,
            menu: [
              engines.map((engine) => ({
                id: engine,
                label: upscaleEngines[engine].label,
                icon: icons.upscale,
                selected: quick.engine === engine,
                onClick: () => quick.setEngine(engine),
              })),
            ],
          },
        ]
      : engines.length === 1
        ? [
            {
              id: "upscale-engine",
              label: upscaleEngines[engines[0]].label,
              icon: icons.upscale,
              selected: true,
              disabled: true,
            },
          ]
        : []),
    ...((status?.qualities ?? upscaleQualities).length > 1
      ? [
          {
            id: "upscale-quality",
            label: "Upscale Quality",
            icon: icons.upscale,
            choice: {
              value: quick.quality,
              options: (status?.qualities ?? upscaleQualities).map((value) => ({
                value,
                label: titleCase(value),
              })),
              onChange: (value: string) => quick.setQuality(value as typeof quick.quality),
            },
          },
        ]
      : []),
    ...(status?.targets.length
      ? [
          {
            id: "upscale-size",
            label: "Upscale Size",
            icon: icons.upscale,
            choice: {
              value: String(quick.target),
              options: [
                { value: "0", label: "Auto" },
                ...status.targets.map((value) => ({
                  value: String(value),
                  label: `${value / 1024}K`,
                })),
              ],
              onChange: (value: string) => quick.setTarget(Number(value) as typeof quick.target),
            },
          },
        ]
      : []),
    // Face Detail joins every run from here once checked; disabled where the worker can't.
    ...(image && quick.engine === "seedvr2"
      ? [
          {
            id: "upscale-face",
            label: "Face Detail",
            icon: icons.faceDetail,
            checked: quick.faceDetail,
            disabled: !quick.faceAvailable,
            keepOpen: true,
            onClick: () => quick.setFaceDetail(!quick.faceDetail),
          },
          ...(quick.downloadFaceDetector
            ? [
                {
                  id: "upscale-face-download",
                  label: "Download Face Detector",
                  icon: icons.download,
                  disabled: quick.downloadFaceDetector.pending,
                  onClick: quick.downloadFaceDetector.run,
                },
              ]
            : []),
        ]
      : []),
  ];
}
/**
 * Saved versions and queued work have controls even while the worker is unavailable.
 */
export function useUpscaleAction(
  item: MediaItem,
  {
    ready,
    compare,
    onCompare,
    onVersionChange,
  }: {
    ready: boolean;
    compare?: boolean;
    onCompare?: () => void;
    onVersionChange?: (id: string, active: boolean) => void;
  },
): Action | false {
  const image = ready && item.type === "image";
  // Phones compare an upscale above its original.
  const phone = usePhone();
  const cache = useQueryClient();
  const version = useItemMutation(item.id, "upscale-version", {
    mutationFn: (active: boolean) =>
      post<{ upscaleActive: boolean }>("/api/upscale/toggle", { galleryItemId: item.id, active }),
    onSuccess: (result) => {
      onVersionChange?.(item.id, result.upscaleActive);
      void cache.invalidateQueries({ queryKey: galleryKey });
    },
  });
  const upscaled = Boolean(item.upscale?.url && !item.upscale.withRun);
  const quick = useQuickUpscale(item, ready);
  const stop = useStopUpscale(item);
  return (
    ready &&
    (upscaled || stop || quick.available || quick.queue.isPending) &&
    itemAction("upscale", {
      // With an upscale, switching between it and the original comes first, its usual click.
      ...(upscaling(item) && { icon: Running }),
      pressed: upscaled && Boolean(item.upscaleActive),
      loading: quick.queue.isPending && !upscaled,
      disabled: version.isPending,
      menu: [
        upscaled
          ? [
              {
                id: "show-upscale",
                label: "Show Upscale",
                icon: icons.show,
                checked: Boolean(item.upscaleActive),
                disabled: version.isPending,
                onClick: () => version.mutate(!item.upscaleActive),
              },
              ...(onCompare && image
                ? [
                    {
                      id: "compare-upscale",
                      label: "Compare Upscale",
                      icon: phone ? icons.compareStacked : icons.compareSideBySide,
                      checked: Boolean(compare),
                      onClick: onCompare,
                    },
                  ]
                : []),
            ]
          : [],
        quick.available ? upscaleSettings(quick, image) : [],
        stop
          ? [
              {
                id: "stop-upscale",
                label: "Stop Upscale",
                icon: icons.stop,
                disabled: stop.isPending,
                loading: stop.isPending,
                onClick: stop.stop,
              },
            ]
          : quick.available
            ? [
                {
                  id: upscaled ? "upscale-again" : "upscale-run",
                  label: upscaled ? "Upscale Again" : "Upscale",
                  icon: upscaled ? icons.retry : icons.upscale,
                  disabled: quick.queue.isPending || !quick.canQueue,
                  onClick: quick.run,
                },
              ]
            : [],
      ],
    })
  );
}
