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

/** An item's Upscale menu: scale or size and model, then Upscale and its result A–Z, then Stop. */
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
  // For an image, the long sides the engine reaches, as "To 2K".
  const targets = (m: StoreMedia): [string, string][] =>
    m.kind === "image"
      ? (ready(upscalers)?.find((e) => e.id === choices.engine(false))?.targets ?? []).map((t) => [
          String(t),
          `To ${edgeLabel(t)}`,
        ])
      : [];
  const sizeItems = (section: string, sizes: [string, string][]): MenuItem[] =>
    sizes.map(([key, label], i) => ({
      section: i ? undefined : section,
      label,
      checked: choices.size() === key,
      onSelect: () => choices.setSize(key),
    }));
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
    ...sizeItems("Scale", [
      ["2x", "2×"],
      ["4x", "4×"],
    ]),
    ...sizeItems("Size", targets(m)),
    ...engines().map((e, i) => ({
      section: i ? undefined : "Model",
      label: e.name,
      checked: choices.engine(m.kind === "video") === e.id,
      disabled: m.kind === "video" && !e.videos,
      onSelect: () => choices.setEngine(e.id),
    })),
    {
      divider: true,
      label: "Compare Upscale",
      disabled: !m.upscaleId,
      onSelect: () => openUpscaleCompare(m),
    },
    {
      label: "Show Upscale",
      disabled: !m.upscaleId,
      onSelect: () => openViewer({ id: m.upscaleId!, kind: m.kind }),
    },
    { label: "Upscale", onSelect: () => jobs.upscale(m, choices.sizeRequest()) },
    {
      divider: true,
      label: "Stop Upscale",
      disabled: !running(m),
      onSelect: () => void cancel.mutate(running(m)!.id),
    },
  ];
}
