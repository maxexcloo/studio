import type { StoreMedia } from "../../api/types.gen";
import { useUpscalers } from "../../queries/edits";
import { useCancel, useQueueJobs } from "../../queries/jobs";
import { modelName, useModels } from "../../queries/models";
import type { MenuItem } from "../../ui/menu";
import { useOpenViewer } from "../viewer/link";
import { openUpscaleCompare } from "../viewer/upscale";
import { useItemChoices, type useItemJobs } from "./item-jobs";
import { ready } from "./menu-parts";

/** A long side named as the composer names sizes: 2048 px reads 2K. */
const edgeLabel = (edge: number) => (edge % 1024 ? `${edge} px` : `${edge / 1024}K`);

/** An item's Upscale menu: size and model, then Upscale, its result and Stop. */
export function useUpscaleMenu(jobs: ReturnType<typeof useItemJobs>) {
  const openViewer = useOpenViewer();
  const choices = useItemChoices(),
    upscalers = useUpscalers(),
    models = useModels(),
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
  // Each engine by its Radiance name, A–Z; twins that share one add their ID.
  const engines = () => {
    const named = (ready(upscalers) ?? []).map((e) => ({
      ...e,
      name: modelName(ready(models), e.id),
    }));
    return named
      .map((e) => ({
        ...e,
        name: named.filter((o) => o.name === e.name).length > 1 ? `${e.name} · ${e.id}` : e.name,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };
  return (m: StoreMedia): MenuItem[] => [
    ...sizes(m).map(([key, label], i) => ({
      section: i ? undefined : "Size",
      label,
      checked: choices.size() === key,
      onSelect: () => choices.setSize(key),
    })),
    ...engines().map((e, i) => ({
      section: i ? undefined : "Model",
      label: e.name,
      checked: choices.engine(m.kind === "video") === e.id,
      disabled: m.kind === "video" && !e.videos,
      onSelect: () => choices.setEngine(e.id),
    })),
    { divider: true, label: "Upscale", onSelect: () => jobs.upscale(m, choices.sizeRequest()) },
    {
      label: "Show Upscale",
      disabled: !m.upscaleId,
      onSelect: () => openViewer({ id: m.upscaleId!, kind: m.kind }),
    },
    { label: "Compare Upscale", disabled: !m.upscaleId, onSelect: () => openUpscaleCompare(m) },
    {
      label: "Stop Upscale",
      disabled: !running(m),
      onSelect: () => void cancel.mutate(running(m)!.id),
    },
  ];
}
