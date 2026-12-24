import { Download, ExternalLink, Film, Image as ImageIcon, Images, Library, User } from "lucide";

import type { CivitaiItem, CivitaiModel as Model, CivitaiModelVersion } from "../../api/types.gen";
import { civitaiKeys, civitaiQueries } from "../../data/plugins/civitai/queries";
import { queryClient } from "../../queries/client";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import type { ExternalAction } from "../browse/external-viewer";
import type { Hides } from "../browse/hides";
import type { Hideable, Offer } from "../browse/offer";
import { USES, type Use } from "../browse/use";
import type { Handoff } from "./civitai-actions";
import { followed, toggleFollow } from "./civitai-following";
import { civitaiPage } from "./civitai-link";
import { collectionItems, type Ref, type Saved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { installable, mature, showOnly, type Tab } from "./civitai-options";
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

/** One of Studio's uses for an image or video, which imports it first. */
const useOf = (item: CivitaiItem, handoff: Handoff, wanted: Use): ExternalAction => {
  const u = USES.find((x) => x.use === wanted)!;
  return {
    label: u.label,
    icon: <Icon of={u.icon} />,
    busy: handoff.busy(),
    run: () => handoff.use(item, wanted),
  };
};

/** Making from an image or video, as each kind can; Animate, Edit and Recreate open the gallery's own choices. */
export function mediaFirst(item: CivitaiItem, handoff: Handoff): ExternalAction[] {
  const make = (wanted: "animate" | "edit" | "recreate"): ExternalAction => ({
    ...useOf(item, handoff, wanted),
    items: () => handoff.menu(item, wanted),
  });
  return [
    make("edit"),
    make("recreate"),
    ...(item.kind !== "video" ? [useOf(item, handoff, "reference"), make("animate")] : []),
  ];
}

/** Importing an image or video, or the post of several it is in, or showing what was imported. */
function mediaImports(
  item: CivitaiItem,
  handoff: Handoff,
  post: CivitaiItem[] = [],
): ExternalAction[] {
  return [
    item.mediaId
      ? {
          label: "Show in Gallery",
          icon: <Icon of={ImageIcon} />,
          run: () => handoff.inGallery(item),
        }
      : useOf(item, handoff, "import"),
    ...(post.length > 1
      ? [
          post.every((m) => m.mediaId)
            ? { label: "Show Run", icon: <Icon of={Images} />, run: () => handoff.showRun(post) }
            : {
                label: "Import All",
                icon: <Icon of={Images} />,
                busy: handoff.busy(),
                run: () => handoff.importAll(post),
              },
        ]
      : []),
  ];
}

/** What the account does with Civitai's items: save, hide and follow. */
export type Keep = { handoff: Handoff; saved: Saved; hides: Hides };

const hideable = (hides: Hides, h: Omit<Hideable, "hidden">): Hideable => ({
  ...h,
  hidden: hides.hides(h),
});

/** Where it leads: the creator's listing of this kind, then its page on Civitai. */
const goTo = (
  creator: string | undefined,
  tab: Tab,
  page: string,
  post?: { id: number; name: string },
): MenuItem[] => [
  ...(creator
    ? [
        {
          label: `More from ${creator}`,
          icon: <Icon of={User} />,
          onSelect: () => showOnly({ tab, creator }),
        },
      ]
    : []),
  // The post of several it came in, its images and videos listed together.
  ...(post
    ? [{ label: "Whole Post", icon: <Icon of={Images} />, onSelect: () => showOnly({ tab, post }) }]
    : []),
  {
    label: "Open on Civitai",
    icon: <Icon of={ExternalLink} />,
    onSelect: () => void open(page, "_blank", "noreferrer"),
  },
];

const follows = (creator?: string) =>
  creator
    ? [
        {
          name: creator,
          // Read as a menu builds its rows, as the follows change after the offer is made.
          get following() {
            return followed(creator);
          },
          toggle: () => toggleFollow(creator),
        },
      ]
    : [];

/**
 * What an image or video offers, for its viewer's bar, its tile and its menu alike. Import All needs
 * its `post`, which the viewer reads and a tile has where it was read before.
 */
export function mediaOffer(
  item: CivitaiItem,
  keep: Keep,
  post = item.postId
    ? queryClient.getQueryData<CivitaiItem[]>(civitaiKeys.post(item.postId))
    : undefined,
): Offer {
  const prompt = item.generation?.prompt;
  const ref: Ref = { kind: "media", id: item.id, name: mediaName(item), prompt };
  const creator = item.username || undefined;
  return {
    source: "civitai",
    first: mediaFirst(item, keep.handoff),
    imports: mediaImports(item, keep.handoff, post),
    saved: !!keep.saved.of(ref),
    toggleSave: () => keep.saved.toggle(ref),
    collections: collectionItems(keep.saved, [ref]),
    follows: follows(creator),
    hides: [
      hideable(keep.hides, {
        kind: "media",
        key: String(item.id),
        role: "item",
        name: ref.name,
        thumbnail: item.thumbnail,
        prompt,
      }),
      ...(creator
        ? [hideable(keep.hides, { kind: "creator", key: creator, role: "creator", name: creator })]
        : []),
    ],
    usePrompt: prompt ? () => keep.handoff.usePrompt(item) : undefined,
    project: keep.handoff.mediaToProject([item]),
    goTo: goTo(
      creator,
      item.kind === "video" ? "videos" : "images",
      civitaiPage(item.source, mature(item.nsfwLevel)),
      item.postId && (post?.length ?? 0) > 1
        ? { id: item.postId, name: creator ? `${creator}'s Post` : "Post" }
        : undefined,
    ),
  };
}

/** More Images and More Videos: a model's, listed in their tabs. */
export const moreActs = (more: (tab: "images" | "videos") => void): ExternalAction[] => [
  { label: "More Images", icon: <Icon of={Images} />, run: () => more("images") },
  { label: "More Videos", icon: <Icon of={Film} />, run: () => more("videos") },
];

/**
 * What a model offers: `lead` (its main action and Recreate from its first sample), More Images and
 * More Videos where `onMore` lists them, then saving, hiding and following its creator.
 */
export function modelOffer(
  m: Model,
  keep: Keep & {
    lead: ExternalAction[];
    onMore?: (tab: "images" | "videos") => void;
    usePrompt?: () => void;
    /** The version shown, else its newest. */
    version?: CivitaiModelVersion;
  },
): Offer {
  const ref: Ref = { kind: "model", id: m.id, name: m.name };
  const creator = m.creator?.username || undefined;
  return {
    source: "civitai",
    first: [...keep.lead, ...(keep.onMore ? moreActs(keep.onMore) : [])],
    saved: !!keep.saved.of(ref),
    toggleSave: () => keep.saved.toggle(ref),
    collections: collectionItems(keep.saved, [ref]),
    follows: follows(creator),
    hides: [
      hideable(keep.hides, {
        kind: "model",
        key: String(m.id),
        role: "item",
        name: m.name,
        thumbnail: m.modelVersions?.[0]?.images?.[0]?.thumbnail,
      }),
      ...(creator
        ? [hideable(keep.hides, { kind: "creator", key: creator, role: "creator", name: creator })]
        : []),
    ],
    usePrompt: keep.usePrompt,
    project: keep.handoff.modelToProject(m, keep.version ?? m.modelVersions?.[0]),
    goTo: goTo(creator, "models", pageOf(modelEntry(m))),
  };
}

/** Reads a model's first sample when it is wanted, as a listing carries only its picture. */
const withSample = (v: CivitaiModelVersion, then: (item: CivitaiItem) => void) => () => {
  const first = v.images?.[0];
  if (!first?.id) return;
  void queryClient.fetchQuery(civitaiQueries.savedMedia([first.id])).then(
    ([item]) => (item ? then(item) : void toast.error("Couldn't read that sample")),
    () => void toast.error("Couldn't read that sample"),
  );
};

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
): ExternalAction | undefined {
  // A listing may not say which version is here, so the model's own page finds its record too.
  const here = on.mine.lora(v.libraryId)?.installed ? v.libraryId : on.mine.installed(m.id)?.id;
  const old = (m.modelVersions ?? []).find(
    (o) => o.id !== v.id && o.baseModel === v.baseModel && on.mine.lora(o.libraryId)?.installed,
  );
  if (here && !old)
    return on.admin
      ? {
          label: "Show in Library",
          icon: <Icon of={Library} />,
          run: () => on.handoff.inLibrary(here),
        }
      : undefined;
  if (v.earlyAccess || !on.installs || !installable(m.type)) return undefined;
  return {
    label: old ? "Update" : "Install",
    icon: <Icon of={Download} />,
    run: () => on.install(old ? { id: v.id, replaces: old.libraryId! } : v.id),
  };
}

/** What a model leads with, in its tile's menu and its page's bar: its main action, then Recreate from its first sample. */
export function modelActs(
  m: Model,
  v: CivitaiModelVersion,
  on: Parameters<typeof modelMain>[2],
): ExternalAction[] {
  const main = modelMain(m, v, on);
  const recreate = USES.find((u) => u.use === "recreate")!;
  return [
    ...(main ? [main] : []),
    ...(v.images?.[0]?.id
      ? [
          {
            label: recreate.label,
            icon: <Icon of={recreate.icon} />,
            run: withSample(v, (item) => on.handoff.use(item, "recreate")),
          },
        ]
      : []),
  ];
}

/** Whether the account hid an entry, or who made it; the listings leave it out. */
export const hiddenEntry = (hides: Hides, e: Entry) =>
  "item" in e
    ? hides.hides(
        { kind: "media", key: String(e.item.id) },
        { kind: "creator", key: e.item.username },
      )
    : hides.hides(
        { kind: "model", key: String(e.model.id) },
        { kind: "creator", key: e.model.creator?.username ?? "" },
      );

/** What a tile offers: an image's or video's own, or a model's with `lead` and `onMore`. */
export const offerOf = (
  e: Entry,
  keep: Keep & { lead?: ExternalAction[]; onMore?: (tab: "images" | "videos") => void },
): Offer =>
  "item" in e ? mediaOffer(e.item, keep) : modelOffer(e.model, { ...keep, lead: keep.lead ?? [] });
