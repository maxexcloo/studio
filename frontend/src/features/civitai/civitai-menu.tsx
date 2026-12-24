import {
  ArrowRight,
  Bookmark,
  Film,
  Download,
  Library,
  ExternalLink,
  Image as ImageIcon,
  Images,
  SquareCheck,
  TextQuote,
  User,
  UserPlus,
  WandSparkles,
} from "lucide";

import type { CivitaiItem, CivitaiModel as Model, CivitaiModelVersion } from "../../api/types.gen";
import { civitaiQueries } from "../../data/plugins/civitai/queries";
import { copy } from "../../lib/clipboard";
import { queryClient } from "../../queries/client";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { menuOf, type Act } from "../browse/actions";
import { USES, type Use } from "../browse/use";
import type { Handoff } from "./civitai-actions";
import { followed, toggleFollow } from "./civitai-following";
import { civitaiPage } from "./civitai-link";
import { collectionItems, type Ref, type Saved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { installable, mature, showOnly } from "./civitai-options";
import { mediaName } from "./civitai-tiles";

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
    icon: <Icon of={Film} />,
    run: () => more("videos"),
  },
];

/**
 * A model's making actions in its tile's menu, the ones its viewer's bar has for the first sample.
 * The sample is read when one is chosen, as a listing carries only its picture.
 */
function sampleActs(v: CivitaiModelVersion, handoff: Handoff): Act[] {
  const first = v.images?.[0];
  if (!first?.id) return [];
  const run = (then: (item: CivitaiItem) => void) => () =>
    void queryClient.fetchQuery(civitaiQueries.savedMedia([first.id])).then(
      ([item]) => (item ? then(item) : void toast.error("Couldn't read that sample")),
      () => void toast.error("Couldn't read that sample"),
    );
  const use = (wanted: Use): Act => {
    const u = USES.find((x) => x.use === wanted)!;
    return {
      group: "make",
      label: u.label,
      icon: <Icon of={u.icon} />,
      run: run((item) => handoff.use(item, wanted)),
    };
  };
  return [
    ...(first.hasPositivePrompt
      ? [
          {
            group: "make" as const,
            label: "Use Prompt",
            icon: <Icon of={WandSparkles} />,
            run: run((item) => handoff.usePrompt(item)),
          },
        ]
      : []),
    use("reference"),
    use("recreate"),
    use("animate"),
  ];
}

/** A model's main action, as its viewer's bar leads with it: where it is in the Library, or installing or updating it. */
function modelMain(
  m: Model,
  v: CivitaiModelVersion,
  on: {
    mine: Mine;
    admin: boolean;
    /** Whether the account may install it now. */
    installs: boolean;
    handoff: Handoff;
    install: (version: number | { id: number; replaces: string }) => void;
  },
): Act | undefined {
  // A listing may not say which version is here, so the model's own page finds its record too.
  const here = on.mine.lora(v.libraryId)?.installed ? v.libraryId : on.mine.installed(m.id)?.id;
  const old = (m.modelVersions ?? []).find(
    (o) => o.id !== v.id && o.baseModel === v.baseModel && on.mine.lora(o.libraryId)?.installed,
  );
  if (here && !old)
    return on.admin
      ? {
          group: "main",
          label: "Show in Library",
          icon: <Icon of={Library} />,
          run: () => on.handoff.inLibrary(here),
        }
      : undefined;
  if (v.earlyAccess || !on.installs || !installable(m.type)) return undefined;
  return {
    group: "main",
    label: old ? "Update" : "Install",
    icon: <Icon of={Download} />,
    run: () => on.install(old ? { id: v.id, replaces: old.libraryId! } : v.id),
  };
}

/** What a model tile's menu leads with, as its viewer's bar does: the main action, then making from its sample. */
export function modelActs(m: Model, v: CivitaiModelVersion, on: Parameters<typeof modelMain>[2]) {
  const main = modelMain(m, v, on);
  return [...(main ? [main] : []), ...sampleActs(v, on.handoff)];
}

/**
 * What a tile's menu offers, in its viewer's order; `install` is there for a LoRA this Studio can
 * install, `onSelect` for a listing's tile and `onMore` for a model's images or videos.
 */
export function tileMenu(
  e: Entry,
  on: {
    handoff: Handoff;
    saved: Saved;
    /** A model's leading actions: its main one, then making from its sample. */
    model?: Act[];
    onSelect?: () => void;
    onMore?: (tab: "images" | "videos") => void;
  },
): MenuItem[] {
  const prompt = "item" in e ? e.item.generation?.prompt : undefined;
  const acts: Act[] =
    "item" in e
      ? mediaActs(e.item, on)
      : [
          ...(on.model ?? []),
          saveAct(on.saved, refOf(e)),
          ...(on.onMore ? moreActs(on.onMore) : []),
          openAct(pageOf(e)),
        ];
  // Where it leads: its creator's listing, and following them, beside its page on Civitai.
  const creator = "item" in e ? e.item.username : e.model.creator?.username;
  const tab = "model" in e ? "models" : e.item.kind === "video" ? "videos" : "images";
  const page = acts.at(-1)!;
  const led: Act[] = creator
    ? [
        ...acts.slice(0, -1),
        {
          ...page,
          row: {
            label: "Go To",
            icon: <Icon of={ArrowRight} />,
            items: [
              {
                label: creator,
                icon: <Icon of={User} />,
                onSelect: () => showOnly({ tab, creator }),
              },
              { label: page.label, icon: page.icon, onSelect: () => void page.run() },
              {
                divider: true,
                label: `${followed(creator) ? "Unfollow" : "Follow"} ${creator}`,
                icon: <Icon of={UserPlus} />,
                onSelect: () => toggleFollow(creator),
              },
            ],
          },
        },
      ]
    : acts;
  return menuOf(
    led,
    on.onSelect && { label: "Select", icon: <Icon of={SquareCheck} />, onSelect: on.onSelect },
    prompt
      ? [{ label: "Copy Prompt", icon: <Icon of={TextQuote} />, onSelect: () => void copy(prompt) }]
      : [],
  );
}
