import { Shuffle, SlidersHorizontal } from "lucide";

import type { StoreMedia } from "../../../api/types.gen";
import { useItemChoices } from "../../../app/items/item-choices";
import {
  edgeLabel,
  imageSizes,
  matchedImageSize,
  resultSize,
  sizeKey,
  strengths,
  videoFits,
} from "../../../app/items/upscale-sizes";
import { keyHint, RATING_KEYS } from "../../../lib/keys/shortcuts";
import { byName } from "../../../lib/lists/sort";
import { ready } from "../../../queries/client/client";
import { useUpscalers } from "../../../queries/models/models";
import { chooseModels } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { type Batch, choice, each, forSeveral, group, shared } from "../../../ui/menus/menu-items";
import { type useItemJobs } from "../runs/item-jobs";
import { useUpscaleVersions } from "./upscales";

/**
 * An item's Upscale menu: a model that upscales at once, All Models, or Choose… for several; the size
 * they upscale to, and the strength where the chosen model takes one; the original and each upscale, ticking the one shown in the item's place; then
 * Compare and Run Again on the upscale shown, else the latest. `keys` hints U on what it
 * does: Original once the item has upscales, else the remembered model.
 */
export function useUpscaleMenu(jobs: ReturnType<typeof useItemJobs>, keys = false) {
  const choices = useItemChoices(),
    upscalers = useUpscalers(),
    versions = useUpscaleVersions();
  const hint = keys ? keyHint(RATING_KEYS.upscale) : undefined;
  const dims = (d: { width: number; height: number }) => `${d.width} × ${d.height}`;
  // What a size makes shows on several only while they are one size.
  const madeOf =
    (hint: string) =>
    ({ items }: Batch) => ({
      hint: new Set(items.map(dims)).size === 1 ? hint : undefined,
    });
  // The scales the image's upscaler runs, then the long sides it reaches, as "2K", each with
  // what it makes; on several, two are one row only where they make the same of every image.
  const sizesOf = (m: StoreMedia, images: StoreMedia[]): MenuItem[] => {
    const engine = ready(upscalers)?.find((e) => e.id === choices.engine(false));
    const list = engine ? imageSizes(m, engine, images) : [];
    const active = matchedImageSize(images, list, choices.sizeRequest());
    const activeKey = active ? sizeKey(active) : undefined;
    return list.map((s, i) => {
      const key = sizeKey(s);
      const made = dims(resultSize(m, s));
      return {
        section: i ? undefined : "Size",
        label: "scale" in s ? `${s.scale}×` : edgeLabel(s.target),
        hint: made,
        checked: key === activeKey,
        keepOpen: true,
        onSelect: () => choices.setSize(key),
        several: madeOf(made),
      };
    });
  };
  // A clip's sizes on its upscaler: Largest, then each whole scale that fits, each with what it makes.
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
        label: "Largest",
        hint: dims(fits.at(-1)!),
        checked: !fitted,
        keepOpen: true,
        onSelect: () => choices.setSize("largest"),
        several: madeOf(dims(fits.at(-1)!)),
      },
      ...fits.map((f) => ({
        label: `${f.scale}×`,
        hint: dims(f),
        checked: fitted && choices.size() === `${f.scale}x`,
        keepOpen: true,
        onSelect: () => choices.setSize(`${f.scale}x`),
        several: madeOf(dims(f)),
      })),
    ];
  };
  // The strength, while the model chosen for the item takes one.
  const strength = (m: StoreMedia): MenuItem[] => {
    const all = m.kind === "video" ? choices.videoEngines(m) : (ready(upscalers) ?? []);
    const engine = all.find((e) => e.id === choices.engine(m.kind === "video")) ?? all[0];
    if (!engine?.strength) return [];
    const row = choice(
      "Strength",
      <Icon of={SlidersHorizontal} />,
      strengths(choices.strength()).map((value) => ({
        label: value === 1 ? "Default · 1" : String(value),
        value,
      })),
      choices.strength(),
      choices.setStrength,
    );
    return group([shared({ ...row, description: "Lower softens added detail." })]);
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
  // The upscale shown, else the latest, run again with its model, size and strength; hidden while
  // the item has no upscales yet, matching Show.
  const results = (m: StoreMedia): MenuItem[] => {
    const all = versions.all(m);
    const u = all.find((x) => x.id === m.upscaleId) ?? all[0];
    if (!u) return [];
    return [
      versions.compare(m),
      {
        label: "Run Again",
        icon: <Icon of={Shuffle} />,
        disabled: !engines(m).length,
        onSelect: () => {
          const size = u.target
            ? { target: u.target }
            : { scale: u.scale || Math.round(u.width / Math.max(1, m.width)) };
          jobs.upscale(m, size, u.model || undefined, u.strength ?? 1);
        },
      },
    ];
  };
  /** Runs a model on each of several items it makes larger. */
  const on = (id: string) =>
    each(
      (m) => jobs.upscale(m, choices.sizeRequest(), id),
      (m) => engines(m).some((e) => e.id === id),
    );
  // Each model upscales at once, remembered for next time; All Models runs every one and Choose…
  // several, remembering none.
  const models = (m: StoreMedia): MenuItem[] => {
    const all = engines(m);
    // The model U runs, on an item with no upscale to show instead.
    const fits = choices.videoEngines(m);
    const remembered = versions.all(m).length
      ? undefined
      : m.kind === "video"
        ? (fits.find((e) => e.id === choices.engine(true)) ?? fits[0])?.id
        : choices.engine(false);
    const rows = all.map((e, i) => ({
      section: i ? undefined : "Model",
      label: e.name,
      hint: e.id === remembered ? hint : undefined,
      onSelect: () => {
        choices.setEngine(e.id);
        jobs.upscale(m, choices.sizeRequest(), e.id);
      },
      several: (batch: Batch) => {
        const all = on(e.id)(batch);
        return {
          ...all,
          hint: undefined,
          onSelect: () => {
            choices.setEngine(e.id);
            all.onSelect();
          },
        };
      },
    }));
    if (all.length < 2) return rows;
    const runs = all.map((e) => ({
      label: e.name,
      onSelect: () => jobs.upscale(m, choices.sizeRequest(), e.id),
      several: on(e.id),
    }));
    const every = (rows: MenuItem[]) => {
      const usable = rows.filter((r) => !r.disabled);
      return {
        disabled: !usable.length,
        onSelect: () => usable.forEach((r) => r.onSelect?.()),
      };
    };
    return [
      ...rows,
      {
        label: "All Models",
        ...every(runs),
        several: (batch) => every(forSeveral(runs, batch)),
      },
      {
        ...chooseModels("Upscale", runs),
        several: (batch) => chooseModels("Upscale", forSeveral(runs, batch)),
      },
    ];
  };
  // A clip already as large as every upscaler makes it says so in its models' place. `all` is what the
  // menu acts on, where that is more than the item it reads.
  const menu = (m: StoreMedia, all = [m]): MenuItem[] => [
    ...(m.kind === "video" && !engines(m).length
      ? [{ label: "Already at the Largest Size", disabled: true }]
      : models(m)),
    ...(m.kind === "video" ? videoSizes(m) : sizesOf(m, all)),
    ...strength(m),
    ...versions.rows(m, { section: "Show", hint }),
    ...results(m),
  ];
  /**
   * Whether the item has an Upscale menu: while an upscaler takes its kind, or it has an upscale to
   * show. A clip no upscaler makes larger keeps it, to say so.
   */
  const available = (m: StoreMedia) =>
    m.kind !== "audio" &&
    (!upscalers.isSuccess ||
      !!m.upscaleId ||
      upscalers.data.some((e) => m.kind !== "video" || e.videos));
  /** Whether an upscaler makes the item larger, so U and Dream's Upscale can run at once. */
  const grows = (m: StoreMedia) =>
    m.kind === "video" ? choices.videoEngines(m).length > 0 : available(m);
  /** Upscales the item immediately with the remembered upscaler and size. */
  const runDefault = (m: StoreMedia) => {
    const all = engines(m);
    if (!all.length) return;
    const isVideo = m.kind === "video";
    const id = (all.find((e) => e.id === choices.engine(isVideo)) ?? all[0])?.id;
    if (!id) return;
    choices.setEngine(id);
    jobs.upscale(m, choices.sizeRequest(), id);
  };
  return Object.assign(menu, { available, grows, runDefault });
}
