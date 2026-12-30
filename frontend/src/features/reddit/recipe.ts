import type { LibraryEntry, MediaAIMetadata } from "../../api/types.gen";
import { matchMetadataLoras } from "../../app/browse/browse-prompt";
import { dataOf } from "../../app/library/library-data";
import type { Model } from "../../queries/models/models";
import { loraBase, runsLora } from "../models/lora-base";

type Runner = Pick<Model, "id" | "family" | "loraBases"> & {
  capabilities: Pick<Model["capabilities"], "kind">;
};

/**
 * The recipe a post's metadata names: its LoRAs installed here, on the first model that runs one of
 * them and makes what the post's item is. `unfit` counts those that model doesn't run, which it
 * leaves out; with no such model there is no recipe, and none of them fit.
 */
export function recipeFor(
  metadata: MediaAIMetadata | undefined,
  kind: string,
  loras: LibraryEntry[] | undefined,
  models: Runner[] | undefined,
) {
  const matched = matchMetadataLoras(metadata?.resources, loras).flatMap((l) => {
    const entry = loras?.find((e) => e.id === l.name);
    return entry
      ? [{ entry, lora: { name: l.name, strength: l.strength, enabled: l.enabled } }]
      : [];
  });
  if (!matched.length || !models) return { unfit: 0 };
  const makers = models.filter((m) => m.capabilities.kind === kind);
  const model = matched.map(({ entry }) => makers.find((m) => runsLora(m, entry))).find((m) => !!m);
  if (!model) return { unfit: matched.length };
  // One whose base and family nothing says is left in, as it may run.
  const fits = matched.filter(
    ({ entry }) => runsLora(model, entry) || (!loraBase(entry) && !dataOf(entry).family),
  );
  return {
    made: { model: model.id, loras: fits.map(({ lora }) => lora) },
    unfit: matched.length - fits.length,
  };
}
