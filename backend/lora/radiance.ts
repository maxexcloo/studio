import { loraCompatibility, loraFamilyId } from "../../shared/profiles.ts";
import type { Graph, NodeId } from "../domain/workflow-modes.ts";
import { familyFromName, refinedFamily } from "../model/family-catalogue.ts";
import { isFastH3, isRadianceNode } from "../providers/radiance.ts";
import { catalogueLoraInfo, loraCatalogue } from "./info.ts";

const isNoct = (model: string) => /^noct(?:q)?(?:[-_. ]|$)/i.test(model.split(/[\\/]/).pop()!);

function radianceBase(model: string, family: unknown) {
  return {
    model,
    family: refinedFamily(familyFromName(model) || loraFamilyId(family), model),
    accepts: Boolean(model) && !isFastH3(model) && !/\biq8r\b/i.test(model),
  };
}

/**
 * Noct stays on its own base and takes LoRAs where that base does (bf16, not IQ8R).
 * Other Radiance models may have a separate LoRA model.
 */
export function workflowLoraBase(
  workflow: {
    defaults?: { model?: unknown };
    family?: unknown;
    graph?: Record<NodeId, Partial<Graph[NodeId]>>;
    loraStack?: { node?: NodeId; model?: string; maxRank?: number } | null;
  },
  modelName = "",
) {
  const { defaults, family, graph, loraStack } = workflow;
  const node =
    graph?.[String(loraStack?.node)] ||
    Object.values(graph || {}).find((node) => isRadianceNode(node?.class_type));
  const declared = String(defaults?.model || node?.inputs?.model || "");
  const model = String(modelName || declared);
  const noct = [model, declared].find(isNoct);
  if (!noct && !isRadianceNode(node?.class_type)) return undefined;
  const base = radianceBase(noct || String(loraStack?.model || model), family);
  return loraStack?.maxRank ? { ...base, maxRank: loraStack.maxRank } : base;
}

/** Fixed adapters may be acceleration/supporting files. Their base requirements still apply. */
export function radianceLorasForBase<T extends { name: string }>(
  loras: readonly T[] | null | undefined,
  workflow: Pick<NonNullable<Parameters<typeof loraCompatibility>[1]>, "family" | "recipe"> & {
    profileId?: string;
  },
  model: unknown,
) {
  if (!loras?.length) return [];
  const loraBase = radianceBase(String(model || ""), workflow.family);
  if (!loraBase.accepts) return [];
  const view = loraCatalogue().loraView();
  return loras.filter(({ name }) => {
    const file =
      Object.hasOwn(view.catalogue, name) || /\.safetensors$/i.test(name)
        ? name
        : `${name}.safetensors`;
    const info = catalogueLoraInfo(file, undefined, view);
    return (
      !info.unavailableReason &&
      loraCompatibility(info, { id: workflow.profileId, recipe: workflow.recipe, loraBase }) !==
        "other"
    );
  });
}
