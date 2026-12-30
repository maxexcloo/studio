import {
  Download,
  ExternalLink,
  Film,
  ImageDown,
  Images,
  Layers,
  Library,
  User,
  WandSparkles,
} from "lucide";

import type { CivitaiItem, CivitaiModel as Model, CivitaiModelVersion } from "../../api/types.gen";
import { stripLoraTags } from "../../app/browse/browse-prompt";
import { civitaiPage } from "../../app/browse/civitai-link";
import { queryClient } from "../../queries/client/client";
import { Icon } from "../../ui/marks/icon";
import type { MenuItem } from "../../ui/menus/menu";
import { toast } from "../../ui/notices/toast";
import type { ExternalAction } from "../browse/external-viewer";
import type { Hides } from "../browse/hides";
import { actionRow, type Hideable, type Offer } from "../browse/offer";
import { USES, type Use } from "../browse/use";
import type { Handoff } from "./civitai-actions";
import type { Ref, Saved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { installable, mature, showOnly, type Tab } from "./civitai-options";
import { isSaved, toggleSaved } from "./civitai-saved-places";
import { mediaName } from "./civitai-tiles";
import { civitaiKeys, civitaiQueries } from "./queries";

/** Prompt and Civitai tags combined so Taste learns even when a post omits its prompt. */
export const civitaiPromptOf = (item: CivitaiItem) => {
  const prompt = item.generation?.prompt ? stripLoraTags(item.generation.prompt) : "";
  const lower = prompt.toLowerCase();
  const tags = (item.tags ?? [])
    .map((t) => t.name.trim())
    .filter((name) => name && !lower.includes(name.toLowerCase()));
  return [prompt, ...tags].filter(Boolean).join(", ") || undefined;
};

/** An image or video as a like keeps it, for Dream to work from. */
export const savedMediaOf = ({ generation, height, kind, url, width }: CivitaiItem) => ({
  height,
  kind,
  prompt: generation?.prompt,
  resources: generation?.resources,
  url,
  width,
});

/** What a tile shows: a model, or an image or video. */
export type Entry = { key: string } & ({ model: Model } | { item: CivitaiItem });
export const modelEntry = (model: Model): Entry => ({ key: `model:${model.id}`, model });
export const mediaEntry = (item: CivitaiItem): Entry => ({ key: `media:${item.id}`, item });
export const modelOf = (e: Entry) => ("model" in e ? e.model : undefined);
export const mediaOf = (e: Entry) => ("item" in e ? e.item : undefined);
export const refOf = (e: Entry): Ref =>
  "model" in e
    ? { kind: "model", id: e.model.id, name: e.model.name }
    : {
        kind: "media",
        id: e.item.id,
        name: mediaName(e.item),
        prompt: civitaiPromptOf(e.item),
        media: savedMediaOf(e.item),
      };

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
    icon: u.icon,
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
  // With a LoRA missing, a press opens Clone.
  const recreate = { ...make("recreate"), direct: handoff.lacks(item) };
  return [make("edit"), recreate, ...(item.kind !== "video" ? [make("animate")] : [])];
}

/** Importing an image or video, or all those it came with (its post or a model's samples), or showing what was imported. */
export function mediaImports(
  item: CivitaiItem,
  handoff: Handoff,
  post: CivitaiItem[] = [],
): ExternalAction[] {
  return [
    item.mediaId
      ? {
          label: "Show in Gallery",
          slot: "Import",
          icon: Images,
          run: () => handoff.inGallery(item),
        }
      : useOf(item, handoff, "import"),
    ...(post.length > 1 && !post.every((m) => m.mediaId)
      ? [
          {
            label: "Import All",
            icon: Images,
            busy: handoff.busy(),
            run: () => handoff.importAll(post),
          },
        ]
      : post.length > 1 && post.every((m) => m.postId === post[0]!.postId)
        ? [{ label: "Show Run", icon: Layers, run: () => handoff.showRun(post) }]
        : []),
  ];
}

/** What the account does with Civitai's items: like, hide, save and follow. */
export type Keep = {
  handoff: Handoff;
  saved: Saved;
  hides: Hides;
  /** Closes what shows the item, as a listing it leads to opens. */
  onLeave?: () => void;
};

const hideable = (hides: Hides, h: Omit<Hideable, "hidden">): Hideable => ({
  ...h,
  hidden: hides.hides(h),
});

/** An entry as Dislike hides it. */
export const hideOf = (hides: Hides, e: Entry): Hideable => {
  const { kind, id, name, prompt } = refOf(e);
  return hideable(hides, {
    kind,
    key: String(id),
    role: "item",
    name,
    thumbnail: "item" in e ? e.item.thumbnail : e.model.modelVersions?.[0]?.images?.[0]?.thumbnail,
    prompt,
  });
};

/** Where it leads: the creator's listing of this kind, then its page on Civitai. */
const goTo = (
  creator: string | undefined,
  tab: Tab,
  page: string,
  onLeave?: () => void,
  post?: { id: number; name: string },
): MenuItem[] => [
  ...(creator
    ? [
        {
          label: `More from ${creator}`,
          icon: <Icon of={User} />,
          onSelect: () => {
            onLeave?.();
            showOnly({ tab, creator });
          },
        },
      ]
    : []),
  // The post of several it came in, its images and videos listed together.
  ...(post
    ? [
        {
          label: "Whole Post",
          icon: <Icon of={Images} />,
          onSelect: () => {
            onLeave?.();
            showOnly({ tab, post });
          },
        },
      ]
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
            return isSaved("creator", creator);
          },
          toggle: () => toggleSaved("creator", creator),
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
  const ref = refOf(mediaEntry(item));
  const creator = item.username || undefined;
  return {
    source: "civitai",
    href: `/browse/civitai/${item.kind === "video" ? "videos" : "images"}/${item.id}`,
    first: mediaFirst(item, keep.handoff),
    imports: mediaImports(item, keep.handoff, post),
    liked: keep.saved.liked([ref]),
    like: () => keep.saved.toggle([ref]),
    collections: keep.saved.rows([ref]),
    follows: follows(creator),
    hides: [
      hideOf(keep.hides, mediaEntry(item)),
      ...(creator
        ? [hideable(keep.hides, { kind: "creator", key: creator, role: "creator", name: creator })]
        : []),
    ],
    usePrompt: item.generation?.prompt ? () => keep.handoff.usePrompt(item) : undefined,
    project: keep.handoff.mediaToProject([item]),
    character: item.kind === "image" ? keep.handoff.toCharacter(item) : undefined,
    iterate: item.kind === "image" ? keep.handoff.toIterate(item) : undefined,
    goTo: goTo(
      creator,
      item.kind === "video" ? "videos" : "images",
      civitaiPage(item.source, mature(item.nsfwLevel)),
      keep.onLeave,
      item.postId && (post?.length ?? 0) > 1
        ? { id: item.postId, name: creator ? `${creator}'s Post` : "Post" }
        : undefined,
    ),
  };
}

/** More Images and More Videos: a model's, listed in their tabs. */
export const moreActs = (more: (tab: "images" | "videos") => void): ExternalAction[] => [
  { label: "More Images", icon: Images, run: () => more("images") },
  { label: "More Videos", icon: Film, run: () => more("videos") },
];

/** A model's sample imports as one action, its bar having no room for more, with an icon apart from Install's. */
const oneImport = (all: ExternalAction[]): ExternalAction[] =>
  all.length > 1
    ? [
        {
          ...all[0]!,
          label: all.some((a) => a.label.startsWith("Import")) ? "Import" : "Imported",
          icon: ImageDown,
          items: () => all.map(actionRow),
        },
      ]
    : all.map((a) => (a.label === "Import" ? { ...a, icon: ImageDown } : a));

/**
 * What a model offers: `lead` (its main action and Recreate from its first sample), More Images and
 * More Videos where `onMore` lists them, then liking, hiding and following its creator.
 */
export function modelOffer(
  m: Model,
  keep: Keep & {
    lead: ExternalAction[];
    /** Importing the sample shown or all of them, else read for a tile when chosen. */
    imports?: ExternalAction[];
    onMore?: (tab: "images" | "videos") => void;
    usePrompt?: () => void;
    /** The version shown, else its newest. */
    version?: CivitaiModelVersion;
  },
): Offer {
  const ref = refOf(modelEntry(m));
  const creator = m.creator?.username || undefined;
  const version = keep.version ?? m.modelVersions?.[0];
  return {
    source: "civitai",
    href: `/browse/civitai/models/${m.id}`,
    first: keep.lead,
    imports: oneImport(keep.imports ?? (version ? sampleImports(m, version, keep.handoff) : [])),
    more: keep.onMore && moreActs(keep.onMore),
    liked: keep.saved.liked([ref]),
    like: () => keep.saved.toggle([ref]),
    collections: keep.saved.rows([ref]),
    save: {
      get saved() {
        return isSaved("model", String(m.id));
      },
      toggle: () => toggleSaved("model", String(m.id), m.name),
    },
    follows: follows(creator),
    hides: [
      hideOf(keep.hides, modelEntry(m)),
      ...(creator
        ? [hideable(keep.hides, { kind: "creator", key: creator, role: "creator", name: creator })]
        : []),
    ],
    usePrompt: keep.usePrompt,
    project: keep.handoff.modelToProject(m, version),
    goTo: goTo(creator, "models", pageOf(modelEntry(m)), keep.onLeave),
  };
}

const readSamples = (ids: number[]) => queryClient.fetchQuery(civitaiQueries.savedMedia(ids));

/** Reads a model's first sample when it is wanted, as a listing carries only its picture. */
const withSample = (v: CivitaiModelVersion, then: (item: CivitaiItem) => void) => () => {
  const first = v.images?.[0];
  if (!first?.id) return;
  void readSamples([first.id]).then(
    ([item]) => (item ? then(item) : void toast.error("Couldn't read that sample.")),
    () => void toast.error("Couldn't read that sample."),
  );
};

/** Importing a model's first sample or all its version's from its tile, which says so in a notice, having no mark to show. */
const sampleImports = (m: Model, v: CivitaiModelVersion, handoff: Handoff): ExternalAction[] =>
  v.images?.[0]?.id
    ? [
        {
          label: "Import",
          icon: ImageDown,
          busy: handoff.busy(),
          run: withSample(v, (item) => handoff.importAll([item])),
        },
        {
          label: "Import All",
          icon: Images,
          busy: handoff.busy(),
          run: () =>
            queryClient
              .fetchQuery(civitaiQueries.model(m.id))
              .then((full) => {
                const images = full.modelVersions?.find((x) => x.id === v.id)?.images ?? [];
                return readSamples(images.flatMap((i) => (i.id ? [i.id] : [])));
              })
              .then(
                (items) =>
                  items.length
                    ? handoff.importAll(items)
                    : void toast.error("Couldn't read those samples."),
                () => void toast.error("Couldn't read those samples."),
              ),
        },
      ]
    : [];

/** The installed LoRA a model is here; a listing may not say which version, so its own page finds its record too. */
const installedOf = (m: Model, v: CivitaiModelVersion, mine: Mine) =>
  mine.lora(v.libraryId)?.installed ? v.libraryId : mine.installed(m.id)?.id;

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
  const here = installedOf(m, v, on.mine);
  const old = (m.modelVersions ?? []).find(
    (o) => o.id !== v.id && o.baseModel === v.baseModel && on.mine.lora(o.libraryId)?.installed,
  );
  if (here && !old)
    return on.admin
      ? {
          label: "Show in Library",
          slot: "Install",
          icon: Library,
          run: () => on.handoff.inLibrary(here),
        }
      : undefined;
  if (v.earlyAccess || !on.installs || !installable(m.type)) return undefined;
  return {
    label: old ? "Update" : "Install",
    slot: "Install",
    icon: Download,
    run: () => on.install(old ? { id: v.id, replaces: old.libraryId! } : v.id),
  };
}

/** What a model leads with in its tile's menu: its main action, Use in Composer once installed, then Recreate from its first sample. */
export function modelActs(
  m: Model,
  v: CivitaiModelVersion,
  on: Parameters<typeof modelMain>[2],
): ExternalAction[] {
  const main = modelMain(m, v, on);
  const use = on.handoff.useLora(installedOf(m, v, on.mine));
  const recreate = USES.find((u) => u.use === "recreate")!;
  return [
    ...(main ? [main] : []),
    ...(use ? [{ label: "Use in Composer", icon: WandSparkles, run: use }] : []),
    ...(v.images?.[0]?.id
      ? [
          {
            label: recreate.label,
            icon: recreate.icon,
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
