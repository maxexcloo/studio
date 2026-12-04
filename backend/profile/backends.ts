/**
 * Combine Backends (MCP combine_backends tool): an administrator's explicit, repeatable action,
 * never run at startup. It makes one profile of a model's Radiance and ComfyUI profiles.
 *
 * Candidates are pairs of profiles of the same kind, family and model name (the name's first
 * segment, "Krea 2 Turbo" in "Krea 2 Turbo · Radiance · Fast · 8 Steps"): one whose graph runs on
 * Radiance nodes and one that runs on ComfyUI's. Each pair lists what differs (steps, size,
 * references, modes, LoRAs, guide). The administrator picks pairs, each one's name and the backend
 * it runs on by default.
 *
 * Applying writes the combined profile (`studio.backend` and
 * `studio.backends.<id>`, custom-workflows.ts) as a new profile with its own version history, gives
 * it the default backend's guide binding and negatives and drops both old ids' guide entries, then
 * removes the old files; their version history stays, so a seed never brings them back. Workflow
 * preferences and run timings (per backend) move to the combined profile. Owner records are left
 * as they are and report the old profiles as missing, as after Remove Profile.
 */
import fs from "node:fs";
import path from "node:path";

import { profileNameParts } from "../../shared/profiles.ts";
import { renameTimingKeys } from "../domain/timings.ts";
import {
  type StudioDocument,
  backendIdsOf,
  graphFromJson,
  metadataFromJson,
  profileBackendLabels,
  sharedProfileFields,
  userWorkflowsDir,
} from "../generation/custom-workflows.ts";
import { createEditableProfile, listEditableProfiles, readEditableProfile } from "./editor.ts";
import { conflict, guideStore, hashOf, profileStore } from "./store.ts";
import { repointWorkflowPreferences } from "./workflow-catalogue.ts";

type Backend = "radiance" | "comfyui";
type PairMember = { id: string; name: string; hash: string };
type ProfileMember = PairMember & {
  raw: StudioDocument;
  kind: string;
  family: string;
};
type Guides = {
  profiles?: Record<string, { pack?: string }>;
  negatives?: Record<string, { effect?: string }>;
};
type Selection = {
  radiance?: string;
  comfyui?: string;
  name?: string;
  backend?: string;
};

const invalid = (message: string) => Object.assign(new Error(message), { status: 400 });
const pairKey = (radiance?: string, comfyui?: string) => `${radiance}+${comfyui}`;

/** The backend a single-graph profile runs on, from its graph's nodes; "" for a provider (Grok) or an empty graph. */
export function graphBackend(raw: StudioDocument | null | undefined) {
  const classes = Object.values(graphFromJson(raw) || {}).map((node) => String(node?.class_type));
  if (!classes.length || classes.includes("GrokMedia")) return "";
  return classes.some((name) => name.startsWith("Radiance")) ? "radiance" : "comfyui";
}

/**
 * The combined profile's suggested name: the segments both names share, in the ComfyUI name's order,
 * so "Krea 2 Turbo · Radiance · Fast · 8 Steps" and "Krea 2 Turbo · ComfyUI · Fast · 8 Steps · 1
 * Reference" suggest "Krea 2 Turbo · Fast · 8 Steps"; the backend and what differs are left out.
 */
function sharedName(radiance: string, comfyui: string) {
  const other = new Set(profileNameParts(radiance).map((part) => part.toLowerCase()));
  const [model, ...rest] = profileNameParts(comfyui);
  return [model, ...rest.filter((part) => other.has(part.toLowerCase()))].join(" · ");
}

/** The combined profile's id: either id without its backend ending, else the ComfyUI id with `-combined`. */
const combinedId = (radianceId: string, comfyuiId: string) =>
  comfyuiId.endsWith("-comfyui")
    ? comfyuiId.replace(/-comfyui$/, "")
    : radianceId.endsWith("-radiance")
      ? radianceId.replace(/-radiance$/, "")
      : `${comfyuiId}-combined`;

/** Which guide a profile reads: its binding's pack, else its family's, with any own fields it keeps over it. */
function guideName(raw: StudioDocument, guides: Guides | null, id: string) {
  const pack = guides?.profiles?.[`custom:${id}`]?.pack || "Family Guide";
  const prompting = raw?.studio?.prompting;
  const own = prompting && typeof prompting === "object" ? Object.keys(prompting).sort() : [];
  return own.length ? `${pack} + Own ${own.join(", ")}` : pack;
}

/** What differs between a pair, as `[{label, radiance, comfyui}]`; equal values are left out. */
function differences(radiance: ProfileMember, comfyui: ProfileMember, guides: Guides | null) {
  const show = (member: ProfileMember): Record<string, string> => {
    const workflow = metadataFromJson(member.raw);
    const { width, height, steps } = workflow.defaults || {};
    const negative = guides?.negatives?.[`custom:${member.id}`];
    return {
      Steps: steps ? String(steps) : "—",
      Size: width && height ? `${width}×${height}` : "—",
      References: String(workflow.mediaInputs?.length || 0),
      Modes: Object.keys(workflow.imageModes || {}).join(", ") || "—",
      LoRAs: workflow.loraStack ? `Up to ${workflow.loraStack.max}` : "None",
      Guide: guideName(member.raw, guides, member.id),
      "Negative Prompt": negative?.effect ? String(negative.effect) : "—",
    };
  };
  const left = show(radiance);
  const right = show(comfyui);
  return Object.keys(left)
    .filter((label) => left[label] !== right[label])
    .map((label) => ({ label, radiance: left[label], comfyui: right[label] }));
}

/**
 * What Combine Backends offers now: `pairs` ({radiance, comfyui, id, name, kind, family,
 * differences}), each member as {id, name, hash}. A profile in several pairs (one Radiance
 * profile and two ComfyUI ones of a model) can be combined in only one. `hash` identifies the pairs
 * and every file in them, so applying refuses a stale preview.
 */
export function backendCandidates() {
  const guides = guideStore().read();
  const groups = new Map<string, Record<Backend, ProfileMember[]>>();
  for (const item of listEditableProfiles()) {
    if (!item.readable) continue;
    const { text, hash } = readEditableProfile(item.id);
    const raw: StudioDocument = JSON.parse(text);
    if ((raw?.studio?.id || item.id) !== item.id || backendIdsOf(raw).length) continue;
    const backend = graphBackend(raw);
    if (!backend) continue;
    const model = String(item.name).split("·")[0].trim().toLowerCase();
    const key = `${item.kind}\u0000${item.family}\u0000${model}`;
    const group = groups.get(key) || { radiance: [], comfyui: [] };
    group[backend].push({ ...item, hash, raw });
    groups.set(key, group);
  }
  const pairs = [];
  for (const { radiance, comfyui } of groups.values())
    for (const left of radiance)
      for (const right of comfyui)
        pairs.push({
          key: pairKey(left.id, right.id),
          id: combinedId(left.id, right.id),
          name: sharedName(left.name, right.name) || right.name,
          kind: right.kind,
          family: right.family,
          radiance: { id: left.id, name: left.name, hash: left.hash },
          comfyui: { id: right.id, name: right.name, hash: right.hash },
          differences: differences(left, right, guides),
        });
  pairs.sort((a, b) => a.key.localeCompare(b.key));
  return {
    hash: hashOf(pairs.map(({ key, radiance, comfyui }) => [key, radiance.hash, comfyui.hash])),
    pairs,
  };
}

/** The combined profile's text: the shared fields, `backend` and each backend's own block with its graph. */
export function combinedText(
  id: string | undefined,
  name: string | undefined,
  backend: Backend,
  members: Record<Backend, StudioDocument>,
) {
  const blocks = Object.fromEntries(
    Object.entries(members).map(([key, raw]) => [
      key,
      { ...raw.studio, graph: graphFromJson(raw) },
    ]),
  );
  const first = blocks[backend];
  const shared = {
    id,
    name,
    kind: first.kind,
    family: first.family,
    ...(Object.values(blocks).some((block) => block.uncensored === true)
      ? { uncensored: true }
      : {}),
    ...(first.prompting ? { prompting: first.prompting } : {}),
  };
  const backends: Record<string, Record<string, unknown>> = {};
  for (const key of Object.keys(profileBackendLabels).filter((key) => blocks[key])) {
    const own = Object.fromEntries(
      Object.entries(blocks[key]).filter(([field]) => !sharedProfileFields.includes(field)),
    );
    // Guidance that differs from the shared one stays with its backend, so nothing is lost.
    if (
      blocks[key].prompting &&
      JSON.stringify(blocks[key].prompting) !== JSON.stringify(shared.prompting)
    )
      own.prompting = blocks[key].prompting;
    backends[key] = own;
  }
  return `${JSON.stringify({ studio: { ...shared, backend, backends } }, null, 2)}\n`;
}

/**
 * Combines the pairs `selections` picks from the preview `hash` (`[{radiance, comfyui, name,
 * backend}]`, member ids). Nothing picked is a no-op, so a repeat is safe; a changed preview is
 * refused (409), as is a pair the preview doesn't offer, a profile in two picks or a combined id
 * that already exists. Returns the combined profiles.
 */
export function combineBackends({
  hash,
  selections = [],
  by = "",
}: { hash?: string; selections?: Selection[]; by?: string } = {}) {
  if (!Array.isArray(selections) || !selections.length) return { combined: [] };
  const plan = backendCandidates();
  if (hash !== plan.hash)
    throw conflict("The profiles changed since the preview. Preview them again.");
  const picks = selections.map((selection) => {
    const pair = plan.pairs.find(
      (candidate) => candidate.key === pairKey(selection?.radiance, selection?.comfyui),
    );
    if (!pair) throw invalid("Choose pairs from the preview.");
    const name = String(selection.name ?? pair.name).trim();
    if (!name) throw invalid(`Name the combined ${pair.name} profile.`);
    const backend = selection.backend || "radiance";
    if (backend !== "radiance" && backend !== "comfyui")
      throw invalid("Choose Radiance or ComfyUI as the default backend.");
    return { pair, name: name.slice(0, 200), backend } as const;
  });
  const members = picks.flatMap(({ pair }) => [pair.radiance.id, pair.comfyui.id]);
  if (new Set(members).size !== members.length)
    throw invalid("A profile can join only one combined profile.");
  if (new Set(picks.map(({ pair }) => pair.id)).size !== picks.length)
    throw invalid("Two picked pairs would make the same profile. Pick one of them.");
  const store = profileStore({ workflowsDir: userWorkflowsDir });
  const prepared = picks.map((pick) => {
    const { pair, name, backend } = pick;
    const raws: Record<Backend, StudioDocument> = {
      radiance: JSON.parse(readEditableProfile(pair.radiance.id).text),
      comfyui: JSON.parse(readEditableProfile(pair.comfyui.id).text),
    };
    const text = combinedText(pair.id, name, backend, raws);
    // The same combined file is an apply that stopped part way: this one finishes it.
    const file = path.join(userWorkflowsDir, `${pair.id}.json`);
    const written = fs.existsSync(file) && fs.readFileSync(file, "utf8") === text;
    if (fs.existsSync(file) && !written)
      throw conflict(`A profile named ${pair.id} already exists.`);
    return { ...pick, raws, text, written };
  });

  const guides = guideStore();
  const timingKeys: Record<string, string> = {};
  const combined = [];
  for (const { pair, name, backend, raws, text, written } of prepared) {
    // Unreviewed drafts stay unreviewed: either side AI-Drafted marks the combined profile so.
    const drafted = [pair.radiance.id, pair.comfyui.id].some(
      (id) => store.meta(id)?.aiDrafted === true,
    );
    if (!written)
      createEditableProfile(pair.id, text, {
        by,
        origin: "studio",
        aiDrafted: drafted,
        note: `Combined from ${pair.radiance.id} and ${pair.comfyui.id}`,
      });
    guides.moveProfileBindings(
      {
        from: `custom:${pair[backend].id}`,
        to: `custom:${pair.id}`,
        remove: [`custom:${pair.radiance.id}`, `custom:${pair.comfyui.id}`],
      },
      {
        by,
        note: `Combined ${pair.radiance.id} and ${pair.comfyui.id} into ${pair.id}`,
      },
    );
    for (const key of ["radiance", "comfyui"] as const) {
      const from = pair[key].id;
      const { text } = readEditableProfile(from);
      // History keeps the removed definition, and marks the id as one Studio held.
      store.record(from, text, { by, origin: "studio", note: `Before combining into ${pair.id}` });
      const kind = raws[key].studio?.kind === "video" ? "video" : "image";
      timingKeys[`${kind}:custom:${from}`] = `${kind}:custom:${pair.id}@${key}`;
    }
    for (const key of ["radiance", "comfyui"] as const)
      fs.rmSync(path.join(userWorkflowsDir, `${pair[key].id}.json`));
    combined.push({
      id: pair.id,
      name,
      backend,
      from: [pair.radiance.id, pair.comfyui.id],
    });
  }
  const kept = new Map(
    combined.flatMap(({ id, from }) => from.map((old) => [`custom:${old}`, `custom:${id}`])),
  );
  repointWorkflowPreferences((id) => kept.get(id) ?? id);
  renameTimingKeys(timingKeys);
  return { combined };
}
