import type { GenerationInput } from "../../shared/queue.ts";

type Reference = { slot?: string; assetId?: unknown; comfyName?: unknown };
export type NodeId = string | number;
type WorkflowNode = { class_type: string; inputs: Record<string, unknown> };
export type Graph = Record<NodeId, WorkflowNode>;
export type Workflow = {
  kind?: string;
  family?: string;
  graph: Graph;
  mediaInputs?: {
    id: string;
    follows?: string;
    required?: boolean;
    min?: number;
    control?: { node?: NodeId } | null;
  }[];
};

const referencesOf = (input: GenerationInput) =>
  (input.referenceAssets || []) as (Reference | null)[];
const suppliedReference = (item: Reference | null): item is Reference =>
  Boolean(item?.assetId || item?.comfyName);

// Keep validation and graph construction on the same image mode.
export function hasReferenceImage(body: GenerationInput) {
  return referencesOf(body).some(suppliedReference);
}

export function resolveImageMode<T extends object>(workflow: T, body: GenerationInput): Partial<T> {
  const { imageModes } = workflow as T & {
    imageModes?: Partial<Record<"reference" | "generate", Partial<T>>>;
  };
  return imageModes?.[hasReferenceImage(body) ? "reference" : "generate"] || workflow;
}

export function selectImageMode<T extends Workflow>(workflow: T, body: GenerationInput): T {
  const references = referencesOf(body).filter(suppliedReference);
  const hasImage = references.length > 0;
  const mode = resolveImageMode(workflow, body);
  if (
    mode === workflow &&
    workflow.kind !== "video" &&
    !(hasImage && workflow.family === "moss_image")
  )
    return workflow;
  const selected = { ...workflow, ...mode, graph: structuredClone(mode.graph || workflow.graph) };
  if (!hasImage && selected.kind !== "video") return selected;

  const slots = selected.mediaInputs || [];
  const supplied = new Set(references.map((item) => item.slot));
  for (const slot of slots) {
    if (supplied.has(slot.id)) {
      if (slot.follows && !supplied.has(slot.follows))
        throw new Error("Add the preceding reference image before additional references.");
      continue;
    }
    if (slot.required || (slot.min ?? 0) > 0) continue;
    omitReference(selected.graph, slot.control?.node);
  }
  if (selected.family === "moss_image") packMossImageInputs(selected.graph);
  return selected;
}

// ComfyUI reads MOSS's variable-length reference inputs in consecutive index order.
function packMossImageInputs(graph: Graph) {
  for (const node of Object.values(graph)) {
    if (node.class_type !== "TextEncodeMOSSImageEdit") continue;
    const keys = Object.keys(node.inputs)
      .filter((key) => /^images\.image_\d+$/.test(key))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const images = keys.map((key) => node.inputs[key]);
    for (const key of keys) delete node.inputs[key];
    for (const [index, image] of images.entries()) node.inputs[`images.image_${index}`] = image;
  }
}

function linkedTo(value: unknown, id: NodeId) {
  return Array.isArray(value) && value.length === 2 && value[0] === id;
}

const referenceInput = (name: string) =>
  name.startsWith("images.") ||
  name.startsWith("ref_images.") ||
  name === "first_frame" ||
  name === "last_frame";

/** How omitting `node`'s inputs `affected` changes it, or nothing where it cannot do without them. */
function omission(node: WorkflowNode, affected: [string, unknown][]) {
  if (node.class_type === "ReferenceLatent" && affected.every(([name]) => name === "latent"))
    return "bypass";
  if (["ImageScaleToTotalPixels", "VAEEncode", "GetImageSize"].includes(node.class_type))
    return "delete";
  if (affected.every(([name]) => referenceInput(name))) return "unlink";
}

const consumers = (graph: Graph, id: NodeId) =>
  Object.entries(graph).flatMap(
    ([consumer, node]): [string, WorkflowNode, [string, unknown][]][] => {
      const affected = Object.entries(node.inputs || {}).filter(([, value]) => linkedTo(value, id));
      return affected.length ? [[consumer, node, affected]] : [];
    },
  );

function omitReference(graph: Graph, loader: NodeId | undefined) {
  // A slot on the generating node itself (Radiance), whose output is the work rather than a
  // reference, stays at its empty default.
  if (
    loader === undefined ||
    !graph[loader] ||
    consumers(graph, loader).some(([, node, a]) => !omission(node, a))
  )
    return;
  const removed = [loader];
  delete graph[loader];
  while (removed.length) {
    const missing = removed.shift()!;
    for (const [id, node, affected] of consumers(graph, missing)) {
      const change = omission(node, affected);
      if (change === "bypass") {
        const replacement = node.inputs.conditioning as readonly unknown[];
        for (const consumer of Object.values(graph)) {
          for (const [name, value] of Object.entries(consumer.inputs || {})) {
            if (linkedTo(value, id)) consumer.inputs[name] = [...replacement];
          }
        }
        delete graph[id];
      } else if (change === "delete") {
        delete graph[id];
        removed.push(id);
      } else if (change === "unlink") {
        for (const [name] of affected) delete node.inputs[name];
      } else {
        throw new Error(
          `Cannot omit optional reference from ${node.class_type}.${affected[0][0]}.`,
        );
      }
    }
  }
}
