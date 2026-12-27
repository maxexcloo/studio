import { useNavigate } from "@solidjs/router";
import { createSignal, flush } from "solid-js";

import { api } from "../../api/client";
import type {
  CivitaiItem,
  CivitaiModel as Model,
  CivitaiModelVersion,
  CivitaiUsedResource,
  StoreMedia,
} from "../../api/types.gen";
import { queries } from "../../data/cache/queries";
import { civitaiQueries } from "../../data/plugins/civitai/queries";
import { importCivitaiMedia } from "../../queries/civitai";
import { queryClient, ready } from "../../queries/client";
import { useDeployment, isAdmin, useMe } from "../../queries/settings";
import { toast } from "../../ui/toast";
import { useAddToProject, type ToAdd } from "../browse/add-to-project";
import { importEach } from "../browse/bulk-import";
import { useMakeMenus } from "../browse/make-menus";
import { setBrowsing } from "../browse/open";
import { matchInstalledLora, stripLoraTags } from "../browse/prompt";
import { useImported, type Use } from "../browse/use";
import { updateDraft, usePrompt as promptDraft } from "../composer/draft";
import { useOpenComposer } from "../composer/over";
import { narrow, openNarrowed } from "../gallery/state";
import { openEditor } from "../library/editor";
import type { Mine } from "./civitai-mine";
import { installable } from "./civitai-options";
import { mediaName } from "./civitai-tiles";

/** What the models an item used are asked for by. */
export const refsOf = (item: CivitaiItem) => {
  const used = item.generation?.resources ?? [];
  return {
    versions: used.flatMap((r) => (r.versionId ? [String(r.versionId)] : [])),
    hashes: used.flatMap((r) => (!r.versionId && r.hash ? [r.hash] : [])),
  };
};

/** Images and videos to add to a project, each imported as it is added. */
export const mediaToAdd = (items: CivitaiItem[]): ToAdd => ({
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
  const installs = useInstalls();
  const [busy, setBusy] = createSignal(false);
  const make = useMakeMenus();
  // Each item's recipe once read, which its Animate and Recreate menus wait for.
  const [recipes, setRecipes] = createSignal<Record<number, Recipe>>({});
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
  /** The model an item used where this Studio runs it, else one that runs its LoRAs installed here, and those LoRAs. */
  const recipe = async (item: CivitaiItem): Promise<Recipe> => {
    const { versions, hashes } = refsOf(item);
    const used: CivitaiUsedResource[] =
      versions.length || hashes.length
        ? await queryClient.fetchQuery(civitaiQueries.resources(versions, hashes)).then(
            (r) => r.items ?? [],
            () => [],
          )
        : [];
    return recipeOf(item, used);
  };
  /** The recipe from what the item used, matching Civitai IDs/hashes first and local LoRA names as fallback. */
  const recipeOf = (item: CivitaiItem, used: CivitaiUsedResource[]): Recipe => {
    const have = used.filter((u) => mine.lora(u.libraryId)?.installed);
    const matchedIds = new Set(have.map((u) => u.libraryId!));
    // Also match name-only LoRAs (from ComfyUI or <lora:name:weight>) against installed Library LoRAs.
    const namedLoras = (item.generation?.resources ?? [])
      .filter((r) => !r.versionId && !r.hash && r.name)
      .flatMap((r) => {
        const entry = matchInstalledLora(r.name, mine.loras());
        if (!entry || matchedIds.has(entry.id)) return [];
        matchedIds.add(entry.id);
        const base =
          (entry.data as { base?: string } | undefined)?.base ?? entry.source?.baseModel ?? "";
        return [{ id: entry.id, base, weight: r.weight || 1 }];
      });
    const own = used.map((u) => mine.serving(u.modelId)).find(Boolean);
    const fromLoraBase =
      (have.length && mine.takers(have[0]!.baseModel)[0]?.id) ||
      (namedLoras.length && mine.takers(namedLoras[0]!.base)[0]?.id);
    const fromItemBase = item.baseModel ? mine.takers(item.baseModel)[0]?.id : undefined;
    const model = own || fromLoraBase || fromItemBase;
    if (!model) return {};
    const weight = (u: CivitaiUsedResource) =>
      item.generation?.resources?.find((r) => String(r.versionId ?? r.hash) === u.ref)?.weight || 1;
    const loras = [
      ...have
        .filter((u) => mine.takers(u.baseModel).some((t) => t.id === model))
        .map((u) => ({ name: u.libraryId!, strength: weight(u), enabled: true })),
      ...namedLoras
        .filter((l) => !l.base || mine.takers(l.base).some((t) => t.id === model))
        .map((l) => ({ name: l.id, strength: l.weight, enabled: true })),
    ];
    return { model, ...(loras.length ? { loras } : {}) };
  };
  return {
    busy,
    /** Writes an item's prompt in Composer, on its model and LoRAs where this Studio has them, importing it automatically. */
    async usePrompt(item: CivitaiItem) {
      if (!item.mediaId) void importCivitaiMedia(item.id).catch(() => {});
      const made = await recipe(item);
      promptDraft(
        item.kind === "video" ? "video" : "image",
        stripLoraTags(item.generation!.prompt!),
        item.generation!.negative ?? "",
        item.generation!.seed ?? "",
      );
      updateDraft(made);
      openComposer();
    },
    /** Animate's, Edit's or Recreate's choices for an item, the gallery's own, which import it once one is chosen. */
    menu(item: CivitaiItem, use: "animate" | "edit" | "recreate") {
      const known = recipes()[item.id];
      if (!known) {
        void recipe(item).then((r) => setRecipes((all) => ({ ...all, [item.id]: r })));
        return [{ label: "Loading…", disabled: true }];
      }
      return make(
        use,
        {
          kind: item.kind === "video" ? "video" : "image",
          prompt: stripLoraTags(item.generation?.prompt ?? ""),
          width: item.width,
          height: item.height,
          model: known.model,
          loras: known.loras?.map(({ name, strength }) => ({ name, strength })),
        },
        () => importCivitaiMedia(item.id),
      );
    },
    /** Imports an item, or takes the copy already imported, then uses it. */
    async use(item: CivitaiItem, use: Use) {
      setBusy(true);
      try {
        const saved = await importCivitaiMedia(item.id);
        // An import shows in place, as the item's Imported mark.
        if (use === "import") return;
        // Read first, as carrying it into Composer closes the browser.
        // One without a prompt has its recreation written, which brings its own model and LoRAs.
        const made = use === "recreate" && saved.prompt.trim() ? await recipe(item) : undefined;
        imported(
          use === "recreate" && saved.prompt
            ? { ...saved, prompt: stripLoraTags(saved.prompt) }
            : saved,
          use,
        );
        if (made) updateDraft(made);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Couldn't import");
      } finally {
        setBusy(false);
      }
    },
    inGallery: (item: CivitaiItem) =>
      go(`/${item.kind === "video" ? "videos" : "images"}/${item.mediaId}`),
    /** A post's images and videos in the gallery, once imported, as their run. */
    async showRun(post: CivitaiItem[]) {
      const first = post.find((m) => m.mediaId);
      if (first)
        openRun(await queryClient.fetchQuery(queries.item(first.mediaId!)), mediaName(first));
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
    /** Add to Project for images and videos, each imported as it is added. */
    mediaToProject: (items: CivitaiItem[]) => toProject(mediaToAdd(items)),
    /**
     * Add to Project for a model's version: the LoRA installed here, else installed first where the
     * account may, else added as one the project goes without.
     */
    modelToProject: (m: Model, v: CivitaiModelVersion | undefined) =>
      toProject({
        title: m.name,
        prompts: [m.name],
        sources: async (project) => {
          const lora = installable(m.type);
          let name = !lora
            ? mine.serving(m.id)
            : mine.lora(v?.libraryId)?.installed
              ? v?.libraryId
              : mine.installed(m.id)?.id;
          if (!name && lora && v && !v.earlyAccess && installs() && !project.tryOff) {
            const d = await api.request("POST /api/library/install", {
              body: { link: `https://civitai.com/models/${m.id}?modelVersionId=${v.id}` },
            });
            name = d.name.replace(/\.[^.]+$/, "");
          }
          return [
            {
              kind: lora ? "lora" : "model",
              site: "civitai",
              title: m.name,
              link: `https://civitai.com/models/${m.id}`,
              name,
              picture: v?.images?.[0]?.thumbnail,
            },
          ];
        },
      }),
    /** Opens an installed LoRA in Library. */
    inLibrary(id: string) {
      const entry = mine.lora(id);
      go("/administration/loras");
      if (entry) openEditor({ entry });
    },
  };
}
export type Handoff = ReturnType<typeof useHandoff>;
