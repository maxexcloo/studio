import { useNavigate } from "@solidjs/router";
import { CopyPlus } from "lucide";
import { createSignal, flush } from "solid-js";

import type {
  CivitaiGeneration,
  CivitaiItem,
  CivitaiModel as Model,
  CivitaiModelVersion,
  CivitaiUsedResource,
  StoreMedia,
} from "../../api/types.gen";
import { leftText, matchInstalledLora, stripLoraTags } from "../../app/browse/browse-prompt";
import { setBrowsing } from "../../app/browse/browsing";
import { narrow, openNarrowed } from "../../app/gallery/gallery-state";
import { dataOf } from "../../app/library/library-data";
import type { Wanted } from "../../app/openers/project-downloads";
import { openEditor } from "../../app/openers/record-editor";
import { useOpenComposer } from "../../app/viewer/over";
import { queries } from "../../data/cache/queries";
import { useDeployment, isAdmin, useMe } from "../../queries/account/settings";
import { queryClient, ready, reportError } from "../../queries/client/client";
import { Icon } from "../../ui/marks/icon";
import type { MenuItem } from "../../ui/menus/menu";
import { group } from "../../ui/menus/menu-items";
import { toast } from "../../ui/notices/toast";
import { importEach, importing } from "../browse/bulk-import";
import { useMakeMenus } from "../browse/make-menus";
import { useImported, type Use } from "../browse/use";
import { useCharacterRow } from "../composer/characters/character-row";
import { updateDraft, usePrompt as promptDraft } from "../composer/draft/draft";
import { useLoraInComposer, useLoraKind } from "../composer/draft/library-record";
import { useAddToProject, type ToAdd } from "../items/send/add-to-project";
import { useIterateRow } from "../items/send/iterate-row";
import { loraBase } from "../models/lora-base";
import { civitaiQueries } from "./cache";
import type { Mine } from "./civitai-mine";
import { installable } from "./civitai-options";
import { mediaName } from "./civitai-tiles";
import { cloneLoras } from "./clone-plan";
import { wantedFrom } from "./project-wants";
import { importCivitaiMedia } from "./queries";

/** The image or video the Clone sheet makes again while open. */
export const [cloning, setCloning] = createSignal<CivitaiItem>();

/** Whether a resource's type, as Civitai or a file names it, is a model. */
export const isModel = (type?: string) => /^(checkpoint|model)$/i.test(type ?? "");

/** An item with all that is known of how it was made, once read, in place of what its listing says. */
export const withMade = (item: CivitaiItem, made?: CivitaiGeneration | null): CivitaiItem =>
  made ? { ...item, generation: made } : item;

/** What the models an item used are asked for by. */
export const refsOf = (item: CivitaiItem) => {
  const used = item.generation?.resources ?? [];
  return {
    versions: used.flatMap((r) => (r.versionId ? [String(r.versionId)] : [])),
    hashes: used.flatMap((r) => (!r.versionId && r.hash ? [r.hash] : [])),
  };
};

/** Images and videos to add to a project, each imported as it is added. */
export const mediaToAdd = (items: CivitaiItem[], wants?: ToAdd["wants"]): ToAdd => ({
  wants,
  title: mediaName(items[0]!),
  prompts: items.map((i) => i.generation?.prompt || mediaName(i)),
  sources: () =>
    Promise.all(
      items.map(async (item) => ({
        kind: item.kind === "video" ? "video" : "image",
        site: "civitai",
        title: mediaName(item),
        link: item.source,
        media: [(await importCivitaiMedia(item.id)).id],
      })),
    ),
});

/** The model and LoRAs an item recreates with here; none where this Studio runs neither. */
type Recipe = { model?: string; loras?: { name: string; strength: number; enabled: boolean }[] };

/** The models an item used, as Civitai names them; null where it couldn't be read. */
type Used = CivitaiUsedResource[] | null;
type Full = { item: CivitaiItem; used: Used };

/** Clone, with how many LoRAs it could install. */
const cloneRow = (item: CivitaiItem, missing?: number): MenuItem => ({
  label: "Clone…",
  description: missing ? leftText(missing) : undefined,
  icon: <Icon of={CopyPlus} />,
  onSelect: () => setCloning(item),
});

/** Whether the account may install LoRAs: an administrator's, with studio-agent beside Radiance. */
export function useInstalls() {
  const me = useMe(),
    deployment = useDeployment();
  return () => isAdmin(me) && !!ready(deployment)?.agent;
}

/** Carries something from Civitai into Studio, leaving the browser where it was to come back to. */
export function useHandoff(mine: Mine) {
  const navigate = useNavigate();
  const openComposer = useOpenComposer();
  const imported = useImported();
  const toProject = useAddToProject();
  const toCharacter = useCharacterRow();
  const toIterate = useIterateRow();
  /** An image's ID in the gallery, importing it where it isn't there yet. */
  const taken = (item: CivitaiItem) =>
    item.mediaId ?? importing(importCivitaiMedia(item.id).then((m) => m.id));
  const installs = useInstalls();
  const [busy, setBusy] = createSignal(false);
  const make = useMakeMenus();
  const me = useMe(),
    kindOf = useLoraKind(),
    inComposer = useLoraInComposer();
  // How items were made and the models they used once read, by ID, which their menus wait for.
  const [read, setRead] = createSignal<Record<number, Full>>({});
  const go = (to: string) => {
    setBrowsing(undefined);
    navigate(to);
  };
  /** The run an import made in the gallery, named `title`. */
  const openRun = (saved: StoreMedia, title: string) => {
    if (!saved.setId) return go(`/${saved.kind === "video" ? "videos" : "images"}/${saved.id}`);
    const kind = saved.kind === "video" ? "video" : "image";
    const run = { id: saved.setId, title };
    setBrowsing(undefined);
    // Civitai's history entry goes first, so the run's takes the gallery's address.
    flush();
    openNarrowed(navigate, kind, () => narrow(kind, { set: run }));
  };
  /** The models an item used, kept for its menus; none where Civitai can't be read. */
  const load = async (listed: CivitaiItem): Promise<Full> => {
    const item = await queryClient.fetchQuery(civitaiQueries.metadata(listed.id)).then(
      (r) => withMade(listed, r.metadata),
      () => listed,
    );
    const { versions, hashes } = refsOf(item);
    const used = await (versions.length || hashes.length
      ? queryClient.fetchQuery(civitaiQueries.resources(versions, hashes)).then(
          (r) => r.items ?? [],
          () => null,
        )
      : []);
    const full = { item, used };
    setRead((all) => ({ ...all, [item.id]: full }));
    return full;
  };
  /** The model an item used where this Studio runs it, else one that runs its LoRAs installed here, those LoRAs, and what is left out. */
  const recipe = ({ item, used }: Full) => {
    const made = recipeOf(item, used ?? []);
    const loras = mine.settled() ? cloneLoras(item.generation, used ?? [], mine.loras()) : [];
    const missing = loras.filter((l) => !l.installed).length;
    const unfit = loras.filter(
      (l) => l.installed && !made.loras?.some((x) => x.name === l.installed),
    ).length;
    return {
      made,
      missing,
      left: used ? leftText(missing, unfit) : "Couldn't read its LoRAs",
    };
  };
  /** The LoRAs and models items used that aren't here, each to be asked about. */
  const wantsOf = async (items: CivitaiItem[]): Promise<Wanted[]> => {
    if (!installs() || !mine.settled()) return [];
    const full = await Promise.all(items.map(load));
    return wantedFrom(
      full.map(({ item, used }) => ({
        base: item.baseModel,
        loras: cloneLoras(item.generation, used ?? [], mine.loras()),
        used: (used ?? []).filter((u) => !mine.serving(u.modelId)),
      })),
      "civitai",
      (base) => !!mine.takers(base).length,
    );
  };
  /** Says what recreating an item left out, with Clone for LoRAs it could install. */
  const tell = (item: CivitaiItem, { left, missing }: { left: string; missing: number }) => {
    if (left)
      toast(left, {
        action:
          missing && item.generation?.prompt
            ? {
                label: "Clone…",
                // Composer's own page has closed the browser, which holds the sheet.
                onClick: () => {
                  setBrowsing("civitai");
                  setCloning(item);
                },
              }
            : undefined,
      });
  };
  /**
   * The recipe from what the item used, matching Civitai IDs/hashes first and local LoRA names as
   * fallback, on a model that makes what the item is.
   */
  const recipeOf = (item: CivitaiItem, used: CivitaiUsedResource[]): Recipe => {
    const kind = item.kind === "video" ? "video" : "image";
    const have = used.filter((u) => mine.lora(u.libraryId)?.installed);
    const matchedIds = new Set(have.map((u) => u.libraryId!));
    // Also match name-only LoRAs (from ComfyUI or <lora:name:weight>) against installed Library LoRAs.
    const namedLoras = (item.generation?.resources ?? [])
      .filter((r) => !r.versionId && r.name)
      .flatMap((r) => {
        const entry = matchInstalledLora(r.name, mine.loras());
        if (!entry || matchedIds.has(entry.id)) return [];
        matchedIds.add(entry.id);
        const { family } = dataOf(entry);
        return [{ id: entry.id, base: loraBase(entry), family, weight: r.weight || 1 }];
      });
    const own = used.map((u) => mine.serving(u.modelId, kind)).find(Boolean);
    const fromLoraBase = [...have.map((u) => u.baseModel), ...namedLoras.map((l) => l.base)]
      .map((base) => mine.takers(base, kind)[0]?.id)
      .find(Boolean);
    const fromItemBase = item.baseModel ? mine.takers(item.baseModel, kind)[0]?.id : undefined;
    const model = own || fromLoraBase || fromItemBase;
    if (!model) return {};
    const runs = (base: string) => mine.takers(base, kind).some((t) => t.id === model);
    const weight = (u: CivitaiUsedResource) =>
      item.generation?.resources?.find((r) => String(r.versionId ?? r.hash) === u.ref)?.weight || 1;
    const loras = [
      ...have
        .filter((u) => runs(u.baseModel))
        .map((u) => ({ name: u.libraryId!, strength: weight(u), enabled: true })),
      ...namedLoras
        // One whose base nothing says goes by its family, and is left out only where that differs.
        .filter((l) => (l.base ? runs(l.base) : !l.family || l.family === mine.familyOf(model)))
        .map((l) => ({ name: l.id, strength: l.weight, enabled: true })),
    ];
    return { model, ...(loras.length ? { loras } : {}) };
  };
  return {
    busy,
    /** Reads ahead what the item shown used, so a press on its Recreate knows what is missing. */
    readAhead(item?: CivitaiItem) {
      if (item?.generation?.prompt && !read()[item.id]) void load(item);
    },
    /** Whether an item that shares its prompt is known to use a LoRA not installed here. */
    lacks(item: CivitaiItem) {
      const full = read()[item.id];
      return !!item.generation?.prompt && !!full && recipe(full).missing > 0;
    },
    /** Writes an item's prompt in Composer, on its model and LoRAs where this Studio has them, importing it automatically. */
    async usePrompt(item: CivitaiItem) {
      if (!item.mediaId) void importCivitaiMedia(item.id).catch(() => {});
      const own = recipe(await load(item));
      promptDraft(
        item.kind === "video" ? "video" : "image",
        stripLoraTags(item.generation!.prompt!),
        item.generation!.negative ?? "",
        item.generation!.seed ?? "",
      );
      updateDraft(own.made);
      openComposer();
      tell(item, own);
    },
    /**
     * Animate's, Edit's or Recreate's choices for an item, the gallery's own, which import it once
     * one is chosen; Clone leads Recreate's where the item shares its prompt.
     */
    menu(item: CivitaiItem, use: "animate" | "edit" | "recreate"): MenuItem[] {
      const full = read()[item.id];
      const known = full && recipe(full);
      const clone: MenuItem[] =
        use === "recreate" && item.generation?.prompt ? [cloneRow(item, known?.missing)] : [];
      if (!known) {
        void load(item);
        return [...clone, { label: "Loading…", disabled: true }];
      }
      const rows = make(
        use,
        {
          kind: item.kind === "video" ? "video" : "image",
          prompt: stripLoraTags(item.generation?.prompt ?? ""),
          width: item.width,
          height: item.height,
          model: known.made.model,
          loras: known.made.loras?.map(({ name, strength }) => ({ name, strength })),
        },
        () => importCivitaiMedia(item.id),
        use === "recreate" ? () => tell(item, known) : undefined,
      );
      return clone.length ? [...clone, ...group(rows)] : rows;
    },
    /** Imports an item, or takes the copy already imported, then uses it; recreating one with a LoRA missing opens Clone instead. */
    async use(item: CivitaiItem, use: Use) {
      setBusy(true);
      try {
        // Read first, as carrying it into Composer closes the browser.
        const own = use === "recreate" ? recipe(await load(item)) : undefined;
        if (own?.missing && item.generation?.prompt) return void setCloning(item);
        const saved = await importCivitaiMedia(item.id);
        // An import shows in place, as the item's Imported mark.
        if (use === "import") return;
        imported(
          use === "recreate" && saved.prompt
            ? { ...saved, prompt: stripLoraTags(saved.prompt) }
            : saved,
          use,
        );
        // One without a prompt has its recreation written, which brings its own model and LoRAs.
        if (own && saved.prompt.trim()) {
          updateDraft(own.made);
          tell(item, own);
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Couldn't import");
      } finally {
        setBusy(false);
      }
    },
    inGallery: (item: CivitaiItem) =>
      go(`/${item.kind === "video" ? "videos" : "images"}/${item.mediaId}`),
    /** A post's images and videos in the gallery, once imported, as their run. */
    showRun(post: CivitaiItem[]) {
      const first = post.find((m) => m.mediaId);
      if (first)
        void queryClient
          .fetchQuery(queries.item(first.mediaId!))
          .then((item) => openRun(item, mediaName(first)), reportError);
    },
    /** Imports a post's images and videos as one run, or a model's samples, each on its own so one that fails doesn't hide the rest. */
    async importAll(post: CivitaiItem[]) {
      setBusy(true);
      try {
        const { failed, items } = await importEach(post, "item", (m) => importCivitaiMedia(m.id));
        const last = items.at(-1);
        if (failed.length || !last) return;
        const videos = items.every((m) => m.kind === "video");
        // A model's samples may come from several posts, and so runs.
        const run = items.every((m) => m.setId === last.setId);
        toast.success(`Imported ${items.length} to ${videos ? "Videos" : "Images"}`, {
          action: run
            ? { label: "Show Run", onClick: () => openRun(last, mediaName(post[0]!)) }
            : undefined,
        });
      } finally {
        setBusy(false);
      }
    },
    /** Character for an image, imported once a person is chosen. */
    toCharacter: (item: CivitaiItem) => toCharacter(() => taken(item)),
    /** Continue in Iterate for an image, imported first. */
    toIterate: (item: CivitaiItem) => toIterate(() => taken(item)),
    /** Add to Dream Project for images and videos, each imported as it is added. */
    mediaToProject: (items: CivitaiItem[]) => toProject(mediaToAdd(items, () => wantsOf(items))),
    /**
     * Add to Dream Project for a model's version: the LoRA installed here, else offered to install where
     * the account may, else added as one the project goes without.
     */
    modelToProject(m: Model, v: CivitaiModelVersion | undefined) {
      const lora = installable(m.type);
      const source = () => ({
        kind: lora ? "lora" : "model",
        site: "civitai",
        title: m.name,
        link: `https://civitai.com/models/${m.id}`,
        name: !lora
          ? mine.serving(m.id)
          : mine.lora(v?.libraryId)?.installed
            ? v?.libraryId
            : mine.installed(m.id)?.id,
        picture: v?.images?.[0]?.thumbnail,
      });
      // A LoRA to install joins once its own Install is pressed, by the name it lands under.
      const waits = () => lora && !source().name && !!v && !v.earlyAccess && installs();
      return toProject({
        title: m.name,
        prompts: [m.name],
        sources: (project) => Promise.resolve(waits() && !project.tryOff ? [] : [source()]),
        wants: () => {
          const base = v?.baseModel;
          const model: Wanted[] =
            base && !source().name && installs() && !mine.takers(base).length
              ? [{ kind: "model", name: base, from: base }]
              : [];
          return Promise.resolve(
            waits()
              ? [
                  ...model,
                  {
                    kind: "lora",
                    name: m.name,
                    from: `https://civitai.com/models/${m.id}?modelVersionId=${v!.id}`,
                    source: source(),
                    picked: true,
                  },
                ]
              : model,
          );
        },
      });
    },
    /** Use in Composer for an installed LoRA: none where the account can't use LoRAs or no model here runs it. */
    useLora(id?: string): (() => void) | undefined {
      const entry = mine.lora(id);
      if (!entry?.installed || me.data?.access.features?.loras === false || !kindOf(entry))
        return undefined;
      return () => {
        inComposer(entry);
        openComposer();
      };
    },
    /** Opens an installed LoRA in Library. */
    inLibrary(id: string) {
      const entry = mine.lora(id);
      go("/administration/loras");
      if (entry) openEditor({ entry });
    },
  };
}
export type Handoff = ReturnType<typeof useHandoff>;
