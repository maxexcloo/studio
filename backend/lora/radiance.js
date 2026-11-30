import { loraCompatibility, loraFamilyId } from "../../shared/profiles.ts";
import { familyFromName, refinedFamily } from "../family-catalogue.js";
import { isFastH3, isRadianceNode } from "../providers/radiance.ts";
import { catalogueLoraInfo, loraCatalogue } from "./info.js";

const isNoct = (model) => /^noct(?:q)?(?:[-_. ]|$)/i.test(model.split(/[\\/]/).pop());

function radianceBase(model, family) {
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
export function workflowLoraBase(workflow, modelName = "") {
  const { defaults, family, graph, loraStack } = workflow;
  const node =
    graph?.[loraStack?.node] ||
    Object.values(graph || {}).find((node) => isRadianceNode(node?.class_type));
  const declared = String(defaults?.model || node?.inputs?.model || "");
  const model = String(modelName || declared);
  const noct = [model, declared].find(isNoct);
  if (!noct && !isRadianceNode(node?.class_type)) return undefined;
  const base = radianceBase(noct || String(loraStack?.model || model), family);
  return loraStack?.maxRank ? { ...base, maxRank: loraStack.maxRank } : base;
}

/** Fixed adapters may be acceleration/supporting files. Their base requirements still apply. */
export function radianceLorasForBase(loras, workflow, model) {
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
