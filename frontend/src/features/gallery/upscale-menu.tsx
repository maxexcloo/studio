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
import { resultSize, videoFits } from "./upscale-sizes";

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
  const dims = (d: { width: number; height: number }) => `${d.width}×${d.height}`;
  const sizeItems = (section: string, sizes: [string, string, string?][]): MenuItem[] =>
    sizes.map(([key, label, hint], i) => ({
      section: i ? undefined : section,
      label,
      hint,
      checked: choices.size() === key,
      keepOpen: true,
      onSelect: () => choices.setSize(key),
    }));
  // An image's scales and the long sides the engine reaches, as "To 2K", each with what it makes.
  const imageSizes = (m: StoreMedia): MenuItem[] => [
    ...sizeItems(
      "Scale",
      [2, 4].map((scale) => [`${scale}x`, `${scale}×`, dims(resultSize(m, { scale }))]),
    ),
    ...sizeItems(
      "Size",
      (ready(upscalers)?.find((e) => e.id === choices.engine(false))?.targets ?? [])
        .filter((t) => t > Math.max(m.width, m.height))
        .map((t) => [String(t), `To ${edgeLabel(t)}`, dims(resultSize(m, { target: t }))]),
    ),
  ];
  // A clip's sizes on its upscaler: Largest, then each whole scale that fits, as "2× · 1024×576".
  // Largest is chosen while the remembered size doesn't fit.
  const videoSizes = (m: StoreMedia): MenuItem[] => {
    const all = choices.videoEngines(m);
    const engine = all.find((e) => e.id === choices.engine(true)) ?? all[0];
    if (!engine) return [];
    const fits = videoFits(m, engine);
    const fitted = fits.some((f) => `${f.scale}x` === choices.size());
    return [
      {
        section: "Size",
        label: `Largest · ${dims(fits.at(-1)!)}`,
        checked: !fitted,
        keepOpen: true,
        onSelect: () => choices.setSize("largest"),
      },
      ...fits.map((f) => ({
        label: `${f.scale}× · ${dims(f)}`,
        checked: fitted && choices.size() === `${f.scale}x`,
        keepOpen: true,
        onSelect: () => choices.setSize(`${f.scale}x`),
      })),
    ];
  };
  // Each engine by its Radiance name, A–Z, only those that make a larger copy of a clip for a
  // video; twins that share a name add their ID.
  const engines = (m: StoreMedia) => {
    const named = m.kind === "video" ? choices.videoEngines(m) : (ready(upscalers) ?? []);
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
  const menu = (m: StoreMedia): MenuItem[] => [
    ...(m.kind === "video" ? videoSizes(m) : imageSizes(m)),
    ...engines(m).map((e, i) => ({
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
  /** Whether the item can grow: a clip only while an upscaler makes a larger copy of it. */
  const available = (m: StoreMedia) =>
    m.kind !== "video" || !upscalers.isSuccess || choices.videoEngines(m).length > 0;
  return Object.assign(menu, { available });
}
