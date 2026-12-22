import { Columns2, RefreshCw } from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { byName } from "../../lib/sort";
import { ready } from "../../queries/client";
import { useUpscalers } from "../../queries/edits";
import { useCachedUpscales, useShowUpscale } from "../../queries/media";
import { chooseModels } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { openUpscaleCompare, useUpscaleNames } from "../viewer/upscale";
import { useItemChoices, type useItemJobs } from "./item-jobs";
import { edgeLabel, imageSizes, resultSize, sizeKey, videoFits } from "./upscale-sizes";

/**
 * An item's Upscale menu: a model that upscales at once, or Choose Models… for several; the size
 * they upscale to; the original and each upscale, ticking the one shown in the item's place; then
 * Compare and Recreate Upscale on the upscale shown, else the latest.
 */
export function useUpscaleMenu(jobs: ReturnType<typeof useItemJobs>) {
  const choices = useItemChoices(),
    upscalers = useUpscalers(),
    upscalesOf = useCachedUpscales(),
    upscaleNames = useUpscaleNames(),
    show = useShowUpscale();
  const dims = (d: { width: number; height: number }) => `${d.width}×${d.height}`;
  // The first size is ticked while the remembered one isn't offered, as it then runs.
  const sizeItems = (sizes: [string, string, string?][]): MenuItem[] =>
    sizes.map(([key, label, hint], i) => ({
      section: i ? undefined : "Size",
      label,
      hint,
      checked: sizes.some(([k]) => k === choices.size()) ? choices.size() === key : !i,
      keepOpen: true,
      onSelect: () => choices.setSize(key),
    }));
  // The scales the image's upscaler runs, then the long sides it reaches, as "To 2K", each with
  // what it makes.
  const sizesOf = (m: StoreMedia): MenuItem[] => {
    const engine = ready(upscalers)?.find((e) => e.id === choices.engine(false));
    return sizeItems(
      (engine ? imageSizes(m, engine) : []).map((s): [string, string, string] => [
        sizeKey(s),
        "scale" in s ? `${s.scale}×` : `To ${edgeLabel(s.target)}`,
        dims(resultSize(m, s)),
      ]),
    );
  };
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
  // The original and each upscale, the one shown ticked, once the item has any.
  const versions = (m: StoreMedia): MenuItem[] => {
    const all = upscalesOf(m.id) ?? [];
    if (!all.length) return [];
    const pick = (upscaleId?: number) => show.mutate({ id: m.id, upscaleId });
    return [
      { section: "Show", label: "Original", checked: !m.upscaleId, onSelect: () => pick() },
      ...upscaleNames.rows(all, pick, m.upscaleId ?? 0),
    ];
  };
  // The upscale shown, else the latest, run again with its model and size.
  const results = (m: StoreMedia): MenuItem[] => {
    const all = upscalesOf(m.id) ?? [];
    const u = all.find((x) => x.id === m.upscaleId) ?? all[0];
    return [
      {
        divider: true,
        label: "Compare",
        icon: <Icon of={Columns2} />,
        disabled: !u,
        onSelect: () => openUpscaleCompare(m, u!.id),
      },
      {
        label: "Recreate Upscale",
        icon: <Icon of={RefreshCw} />,
        disabled: !u || !engines(m).length,
        onSelect: () => {
          const size = u!.target
            ? { target: u!.target }
            : { scale: u!.scale || Math.round(u!.width / Math.max(1, m.width)) };
          jobs.upscale(m, size, u!.model || undefined);
        },
      },
    ];
  };
  // Each model upscales at once, remembered for next time; Choose Models… runs several, remembering none.
  const models = (m: StoreMedia): MenuItem[] => {
    const all = engines(m);
    const rows = all.map((e, i) => ({
      section: i ? undefined : "Model",
      label: e.name,
      onSelect: () => {
        choices.setEngine(e.id);
        jobs.upscale(m, choices.sizeRequest(), e.id);
      },
    }));
    if (all.length < 2) return rows;
    const runs = all.map((e) => ({
      label: e.name,
      onSelect: () => jobs.upscale(m, choices.sizeRequest(), e.id),
    }));
    return [...rows, chooseModels("Upscale", runs)];
  };
  const menu = (m: StoreMedia): MenuItem[] => [
    ...models(m),
    ...(m.kind === "video" ? videoSizes(m) : sizesOf(m)),
    ...versions(m),
    ...results(m),
  ];
  /**
   * Whether the item can grow: a clip only while an upscaler makes a larger copy of it, and an
   * image while there is an upscaler, or an upscale of it to show.
   */
  const available = (m: StoreMedia) =>
    !upscalers.isSuccess ||
    (m.kind === "video"
      ? choices.videoEngines(m).length > 0
      : upscalers.data.length > 0 || !!m.upscaleId);
  return Object.assign(menu, { available });
}
