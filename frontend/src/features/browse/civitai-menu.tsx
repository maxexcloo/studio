import {
  Bookmark,
  BookmarkX,
  Download,
  ExternalLink,
  Image as ImageIcon,
  ListPlus,
  SquareCheck,
  TextQuote,
  WandSparkles,
} from "lucide";

import type { CivitaiItem, CivitaiModel as Model } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import type { Handoff } from "./civitai-actions";
import { civitaiPage } from "./civitai-link";
import { openLists, type Ref, type Saved } from "./civitai-lists";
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

/**
 * What a tile's menu offers; `install` is there for a LoRA this Studio can install, and `onSelect`
 * for a listing's tile. Import or Install leads, then Select; then keeping it, making from it, and
 * the rest, as Reddit's.
 */
export function tileMenu(
  e: Entry,
  on: { handoff: Handoff; saved: Saved; install?: () => void; onSelect?: () => void },
): MenuItem[] {
  const { handoff, saved } = on;
  const ref = refOf(e);
  const url = pageOf(e);
  const item = "item" in e ? e.item : undefined;
  const prompt = item?.generation?.prompt;
  const uses = (...wanted: Use[]) =>
    USES.filter((u) => item && wanted.includes(u.use)).map((u) => ({
      label: u.label,
      icon: <Icon of={u.icon} />,
      onSelect: () => void handoff.use(item!, u.use),
    }));
  return [
    ...group([
      ...(item?.mediaId
        ? [
            {
              label: "Show in Gallery",
              icon: <Icon of={ImageIcon} />,
              onSelect: () => handoff.inGallery(item),
            },
          ]
        : uses("import")),
      ...(on.install
        ? [{ label: "Install", icon: <Icon of={Download} />, onSelect: on.install }]
        : []),
    ]),
    ...(on.onSelect
      ? group([{ label: "Select", icon: <Icon of={SquareCheck} />, onSelect: on.onSelect }])
      : []),
    ...group([
      ...uses("reference"),
      {
        label: saved.of(ref) ? "Remove From Saved" : "Save",
        icon: <Icon of={saved.of(ref) ? BookmarkX : Bookmark} />,
        onSelect: () => saved.toggle(ref),
      },
      {
        label: "Save to List…",
        icon: <Icon of={ListPlus} />,
        onSelect: () => openLists([ref]),
      },
    ]),
    ...group([
      ...uses("animate", "recreate"),
      ...(prompt
        ? [
            {
              label: "Use Prompt",
              icon: <Icon of={WandSparkles} />,
              onSelect: () => handoff.usePrompt(item!),
            },
          ]
        : []),
    ]),
    ...group([
      ...(prompt
        ? [
            {
              label: "Copy Prompt",
              icon: <Icon of={TextQuote} />,
              onSelect: () => void copy(prompt),
            },
          ]
        : []),
      {
        label: "Open on Civitai",
        icon: <Icon of={ExternalLink} />,
        onSelect: () => open(url, "_blank", "noreferrer"),
      },
    ]),
  ];
}
