import { useNavigate } from "@solidjs/router";

import type { StoreMedia } from "../../api/types.gen";
import { useUpscalers } from "../../queries/edits";
import { useCancel, useQueueJobs } from "../../queries/jobs";
import type { MenuItem } from "../../ui/menu";
import { viewerPath } from "../viewer/link";
import { openUpscaleCompare } from "../viewer/upscale";
import { setEngine, setSize, useItemChoices, type useItemJobs } from "./item-jobs";
import { ready } from "./menu-parts";

/** A long side named as the composer names sizes: 2048 px reads 2K. */
const edgeLabel = (edge: number) => (edge % 1024 ? `${edge} px` : `${edge / 1024}K`);

/** An item's Upscale menu: size and model, then Upscale, its result and Stop. */
export function useUpscaleMenu(jobs: ReturnType<typeof useItemJobs>) {
  const navigate = useNavigate();
  const choices = useItemChoices(),
    upscalers = useUpscalers(),
    queue = useQueueJobs(),
    cancel = useCancel();
  // An upscale of this item that is waiting or running.
  const running = (m: StoreMedia) =>
    (queue.isSuccess ? (queue.data ?? []) : []).find(
      (j) =>
        j.action === "upscale" &&
        j.parentId === m.id &&
        (j.status === "queued" || j.status === "running"),
    );
  // 2× and 4×, then the engine's long sides for an image.
  const sizes = (m: StoreMedia): [string, string][] => [
    ["2x", "2×"],
    ["4x", "4×"],
    ...(m.kind === "image"
      ? (ready(upscalers)?.find((e) => e.id === choices.engine(false))?.targets ?? []).map(
          (t): [string, string] => [String(t), edgeLabel(t)],
        )
      : []),
  ];
  return (m: StoreMedia): MenuItem[] => [
    ...sizes(m).map(([key, label], i) => ({
      section: i ? undefined : "Size",
      label,
      checked: choices.size() === key,
      onSelect: () => setSize(key),
    })),
    ...(ready(upscalers) ?? []).map((e, i) => ({
      section: i ? undefined : "Model",
      label: e.id === "seedvr2" ? "SeedVR2" : "Real-ESRGAN",
      checked: choices.engine(m.kind === "video") === e.id,
      disabled: m.kind === "video" && !e.videos,
      onSelect: () => setEngine(e.id),
    })),
    { divider: true, label: "Upscale", onSelect: () => jobs.upscale(m, choices.sizeRequest()) },
    {
      label: "Show Upscale",
      disabled: !m.upscaleId,
      onSelect: () => navigate(viewerPath({ id: m.upscaleId!, kind: m.kind })),
    },
    { label: "Compare Upscale", disabled: !m.upscaleId, onSelect: () => openUpscaleCompare(m) },
    {
      label: "Stop Upscale",
      disabled: !running(m),
      onSelect: () => void cancel.mutate(running(m)!.id),
    },
  ];
}
