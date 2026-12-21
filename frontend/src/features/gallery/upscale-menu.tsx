import { Columns2, Eye } from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { byName } from "../../lib/sort";
import { ready } from "../../queries/client";
import { useUpscalers } from "../../queries/edits";
import { useCachedUpscales } from "../../queries/media";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { useOpenViewer } from "../viewer/link";
import { openUpscaleCompare, useUpscaleNames } from "../viewer/upscale";
import { useItemChoices, type useItemJobs } from "./item-jobs";

/** A long side named as the composer names sizes: 2048 px reads 2K. */
const edgeLabel = (edge: number) => (edge % 1024 ? `${edge} px` : `${edge / 1024}K`);

/**
 * An item's Upscale menu: a scale or size, then a model that upscales at once; then its results,
 * beside the original or alone, each upscale picked from a submenu once there are several.
 */
export function useUpscaleMenu(jobs: ReturnType<typeof useItemJobs>) {
  const choices = useItemChoices(),
    upscalers = useUpscalers(),
    upscalesOf = useCachedUpscales(),
    upscaleNames = useUpscaleNames(),
    openViewer = useOpenViewer();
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
      keepOpen: true,
      onSelect: () => choices.setSize(key),
    }));
  // Each engine by its Radiance name, A–Z, only those that take clips for a video; twins that
  // share a name add their ID.
  const engines = (video: boolean) => {
    const named = (ready(upscalers) ?? []).filter((e) => !video || e.videos);
    return named
      .map((e) => ({
        ...e,
        name: named.filter((o) => o.name === e.name).length > 1 ? `${e.name} · ${e.id}` : e.name,
      }))
      .sort(byName);
  };
  // An action on the latest upscale, or a submenu of every upscale once the item has several.
  const result = (
    m: StoreMedia,
    row: Omit<MenuItem, "onSelect">,
    run: (upscale: number) => void,
  ): MenuItem => {
    const all = m.upscaleId ? (upscalesOf(m.id) ?? []) : [];
    return all.length > 1
      ? { ...row, items: upscaleNames.rows(all, run) }
      : { ...row, disabled: !m.upscaleId, onSelect: () => run(m.upscaleId!) };
  };
  return (m: StoreMedia): MenuItem[] => [
    ...sizeItems("Scale", [
      ["2x", "2×"],
      ["4x", "4×"],
    ]),
    ...sizeItems("Size", targets(m)),
    ...engines(m.kind === "video").map((e, i) => ({
      section: i ? undefined : "Model",
      label: e.name,
      onSelect: () => {
        choices.setEngine(e.id);
        jobs.upscale(m, choices.sizeRequest(), e.id);
      },
    })),
    result(m, { divider: true, label: "Compare", icon: <Icon of={Columns2} /> }, (id) =>
      openUpscaleCompare(m, id),
    ),
    result(m, { label: "View Upscale", icon: <Icon of={Eye} /> }, (id) =>
      openViewer({ id, kind: m.kind }),
    ),
  ];
}
