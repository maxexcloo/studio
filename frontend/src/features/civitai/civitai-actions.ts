import { useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";

import type { CivitaiItem, CivitaiUsedResource } from "../../api/types.gen";
import { civitaiQueries } from "../../data/plugins/civitai/queries";
import { importCivitaiMedia } from "../../queries/civitai";
import { queryClient, ready } from "../../queries/client";
import { useDeployment, isAdmin, useMe } from "../../queries/settings";
import { toast } from "../../ui/toast";
import { setBrowsing } from "../browse/open";
import { useImported, type Use } from "../browse/use";
import { updateDraft, usePrompt as promptDraft } from "../composer/draft";
import { openEditor } from "../library/editor";
import type { Mine } from "./civitai-mine";

/** What the models an item used are asked for by. */
export const refsOf = (item: CivitaiItem) => {
  const used = item.generation?.resources ?? [];
  return {
    versions: used.flatMap((r) => (r.versionId ? [String(r.versionId)] : [])),
    hashes: used.flatMap((r) => (!r.versionId && r.hash ? [r.hash] : [])),
  };
};

/** Whether the account may install LoRAs: an administrator's, with studio-agent beside Radiance. */
export function useInstalls() {
  const me = useMe(),
    deployment = useDeployment();
  return () => isAdmin(me) && !!ready(deployment)?.agent;
}

/** Carries something from Civitai into Studio, leaving the browser where it was to come back to. */
export function useHandoff(mine: Mine) {
  const navigate = useNavigate();
  const imported = useImported();
  const [busy, setBusy] = createSignal(false);
  const go = (to: string) => {
    setBrowsing(undefined);
    navigate(to);
  };
  /** The model an item used where this Studio runs it, else one that runs its LoRAs installed here, and those LoRAs. */
  const recipe = async (item: CivitaiItem): Promise<Parameters<typeof updateDraft>[0]> => {
    const { versions, hashes } = refsOf(item);
    if (!versions.length && !hashes.length) return {};
    const used: CivitaiUsedResource[] = await queryClient
      .fetchQuery(civitaiQueries.resources(versions, hashes))
      .then(
        (r) => r.items ?? [],
        () => [],
      );
    const have = used.filter((u) => mine.lora(u.libraryId)?.installed);
    const own = used.map((u) => mine.serving(u.modelId)).find(Boolean);
    const model = own ?? (have.length && mine.takers(have[0]!.baseModel)[0]?.id);
    if (!model) return {};
    const weight = (u: CivitaiUsedResource) =>
      item.generation?.resources?.find((r) => String(r.versionId ?? r.hash) === u.ref)?.weight || 1;
    return {
      model,
      loras: have
        .filter((u) => mine.takers(u.baseModel).some((t) => t.id === model))
        .map((u) => ({ name: u.libraryId!, strength: weight(u), enabled: true })),
    };
  };
  return {
    busy,
    /** Writes an item's prompt in Composer, on its model and LoRAs where this Studio has them. */
    async usePrompt(item: CivitaiItem) {
      const made = await recipe(item);
      promptDraft(
        item.kind === "video" ? "video" : "image",
        item.generation!.prompt!,
        item.generation!.negative ?? "",
        item.generation!.seed ?? "",
      );
      updateDraft(made);
      go("/create");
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
        imported(saved, use);
        if (made) updateDraft(made);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Couldn't import");
      } finally {
        setBusy(false);
      }
    },
    inGallery: (item: CivitaiItem) =>
      go(`/${item.kind === "video" ? "videos" : "images"}/${item.mediaId}`),
    /** Opens an installed LoRA in Library. */
    inLibrary(id: string) {
      const entry = mine.lora(id);
      go("/administration/loras");
      if (entry) openEditor({ entry });
    },
  };
}
export type Handoff = ReturnType<typeof useHandoff>;
