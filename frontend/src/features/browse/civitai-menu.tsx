import {
  Bookmark,
  Clapperboard,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Images,
  SquareCheck,
  TextQuote,
  WandSparkles,
} from "lucide";

import type { CivitaiItem, CivitaiModel as Model } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { menuOf, type Act } from "./actions";
import type { Handoff } from "./civitai-actions";
import { civitaiPage } from "./civitai-link";
import { collectionItems, type Ref, type Saved } from "./civitai-lists";
import { mature } from "./civitai-options";
import { mediaName } from "./civitai-tiles";
import { USES, type Use } from "./use";

/** What a tile shows: a model, or an image or video. */
export type Entry = { key: string } & ({ model: Model } | { item: CivitaiItem });
export const modelEntry = (model: Model): Entry => ({ key: `model:${model.id}`, model });
export const mediaEntry = (item: CivitaiItem): Entry => ({ key: `media:${item.id}`, item });
export const refOf = (e: Entry): Ref =>
  "model" in e
    ? { kind: "model", id: e.model.id, name: e.model.name }
    : { kind: "media", id: e.item.id, name: mediaName(e.item) };

/** An entry's page on Civitai, which a middle click or Open on Civitai opens. */
export const pageOf = (e: Entry) =>
  "model" in e
    ? civitaiPage(e.model.source ?? `https://civitai.com/models/${e.model.id}`, e.model.nsfw)
    : civitaiPage(e.item.source, mature(e.item.nsfwLevel));

/** What is done with an image or video, for its viewer's bar and its menu alike. */
export function mediaActs(item: CivitaiItem, on: { handoff: Handoff; saved: Saved }): Act[] {
  const { handoff, saved } = on;
  const ref: Ref = { kind: "media", id: item.id, name: mediaName(item) };
  const kept = !!saved.of(ref);
  const use = (wanted: Use, group: Act["group"]): Act => {
    const u = USES.find((x) => x.use === wanted)!;
    return {
      group,
      label: u.label,
      icon: <Icon of={u.icon} />,
      busy: handoff.busy(),
      run: () => handoff.use(item, wanted),
    };
  };
  return [
    item.mediaId
      ? {
          group: "main",
          label: "Show in Gallery",
          icon: <Icon of={ImageIcon} />,
          run: () => handoff.inGallery(item),
        }
      : use("import", "main"),
    ...(item.generation?.prompt
      ? [
          {
            group: "make" as const,
            label: "Use Prompt",
            icon: <Icon of={WandSparkles} />,
            run: () => handoff.usePrompt(item),
          },
        ]
      : []),
    use("reference", "make"),
    use("recreate", "make"),
    use("animate", "make"),
    saveAct(saved, ref, kept),
    openAct(civitaiPage(item.source, mature(item.nsfwLevel))),
  ];
}

/** Save: the bookmark in a bar, the collections in a menu. */
export const saveAct = (saved: Saved, ref: Ref, kept = !!saved.of(ref)): Act => ({
  group: "save",
  label: kept ? "Saved" : "Save",
  icon: <Icon of={Bookmark} class={{ "fill-star text-star": kept }} />,
  on: kept,
  run: () => saved.toggle(ref),
  row: {
    label: "Save to Collection",
    icon: <Icon of={Bookmark} />,
    items: collectionItems(saved, [ref]),
  },
});

export const openAct = (url: string): Act => ({
  group: "browse",
  label: "Open on Civitai",
  icon: <Icon of={ExternalLink} />,
  run: () => open(url, "_blank", "noreferrer"),
});

/** More Images and More Videos: a model's, listed in their tabs. */
export const moreActs = (more: (tab: "images" | "videos") => void): Act[] => [
  { group: "browse", label: "More Images", icon: <Icon of={Images} />, run: () => more("images") },
  {
    group: "browse",
    label: "More Videos",
    icon: <Icon of={Clapperboard} />,
    run: () => more("videos"),
  },
];

/**
 * What a tile's menu offers, in its viewer's order; `install` is there for a LoRA this Studio can
 * install, `onSelect` for a listing's tile and `onMore` for a model's images or videos.
 */
export function tileMenu(
  e: Entry,
  on: {
    handoff: Handoff;
    saved: Saved;
    install?: () => void;
    onSelect?: () => void;
    onMore?: (tab: "images" | "videos") => void;
  },
): MenuItem[] {
  const prompt = "item" in e ? e.item.generation?.prompt : undefined;
  const acts: Act[] =
    "item" in e
      ? mediaActs(e.item, on)
      : [
          ...(on.install
            ? [
                {
                  group: "main" as const,
                  label: "Install",
                  icon: <Icon of={Download} />,
                  run: on.install,
                },
              ]
            : []),
          saveAct(on.saved, refOf(e)),
          ...(on.onMore ? moreActs(on.onMore) : []),
          openAct(pageOf(e)),
        ];
  return menuOf(
    acts,
    on.onSelect && { label: "Select", icon: <Icon of={SquareCheck} />, onSelect: on.onSelect },
    prompt
      ? [{ label: "Copy Prompt", icon: <Icon of={TextQuote} />, onSelect: () => void copy(prompt) }]
      : [],
  );
}
