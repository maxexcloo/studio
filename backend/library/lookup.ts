/**
 * Read-only Library answers for MCP's admin tools (mcp/admin.ts), behind the Library's routes:
 *
 *   lookup     a Civitai model or Hugging Face link, or a Civitai search: its versions and files with
 *              availability, licence and whether a profile here fits, without importing or writing
 *   placement  where model files live: the worker's inventory, free space and whether it is
 *              writable; for one catalogue key, where that file sits
 *
 * Nothing here downloads, writes or deletes. Dependencies are injected so tests run offline.
 */
import { loraCompatibility } from "../../shared/profiles.ts";
import type { civitaiJson } from "../civitai/access.ts";
import { civitaiLink } from "../civitai/import.ts";
import type { HfRequest } from "../model/hf-access.ts";
import type { workerInventory } from "../model/worker-models.ts";
import { civitaiAvailability } from "./availability.ts";
import { catalogueKinds, splitCatalogueKey } from "./catalogue.ts";
import {
  type CivitaiModel,
  civitaiLinks,
  civitaiUncensored,
  detectLink,
  resolveCivitaiModel,
  resolveHuggingFace,
} from "./sources.ts";

type Licence = {
  allowCommercialUse?: unknown;
  allowDerivatives?: unknown;
  allowNoCredit?: unknown;
};
type LookupModel = CivitaiModel & Licence;
type Want = { bytes?: number; file?: string; folder: string; sha256?: string };
type LookupFile = {
  folderGuessed?: boolean;
  name: string;
  note?: string;
  role: string;
  spec: unknown;
  unavailable?: unknown;
  version?: string;
  want: Want;
};
type ProfileVariant = NonNullable<Parameters<typeof loraCompatibility>[1]> & {
  capabilities?: { lora?: boolean };
};
type ProfileWithModes = ProfileVariant & { imageModes?: Record<string, ProfileVariant> };
type LookupProfile = ProfileWithModes & {
  backendOptions?: { profile?: ProfileWithModes; ready?: boolean }[];
  family: string;
  id: string;
  ready?: boolean;
};
type Target = NonNullable<Parameters<typeof loraCompatibility>[0]> & {
  hidden?: boolean;
  role?: string;
  unavailableReason?: string;
};
type Inspect = (want: Want, options: { verify?: boolean }) => Promise<{ status: string }>;
type LookupDependencies = {
  adapter?: (want: Want) => Target | null;
  families?: (baseModel: string) => string[];
  hfRequest?: HfRequest;
  inspect: Inspect;
  json: typeof civitaiJson;
  profiles?: () => Promise<LookupProfile[]>;
};

const maxSearchResults = 5;
const maxVersions = 12;

/** Civitai's licence fields as one small record (unknown stays null). */
export function civitaiLicence(model: Licence = {}) {
  const commercial = model.allowCommercialUse;
  const uses = Array.isArray(commercial)
    ? commercial.map(String)
    : typeof commercial === "string"
      ? [commercial]
      : [];
  return {
    commercial: uses.length ? uses.some((use) => use !== "None") : null,
    ...(uses.length ? { commercialUses: uses } : {}),
    creditRequired: typeof model.allowNoCredit === "boolean" ? !model.allowNoCredit : null,
    derivatives: typeof model.allowDerivatives === "boolean" ? model.allowDerivatives : null,
  };
}

/** A resolved file as a lookup lists it: where it goes, whether it is here and whether it may download. */
async function lookupFile(resource: LookupFile, inspect: Inspect) {
  const found = await inspect(resource.want, {}).catch(() => ({ status: "missing" }));
  return {
    name: resource.want.file || resource.name,
    folder: resource.want.folder,
    role: resource.role,
    version: resource.version || "",
    ...(resource.want.bytes ? { bytes: resource.want.bytes } : {}),
    ...(resource.want.sha256 ? { sha256: resource.want.sha256 } : {}),
    status:
      found.status === "installed"
        ? "installed"
        : found.status === "conflict"
          ? "conflict"
          : "missing",
    downloadable: Boolean(resource.spec) && !resource.unavailable,
    ...(resource.unavailable ? { unavailable: resource.unavailable } : {}),
    ...(resource.folderGuessed ? { folderGuessed: true } : {}),
    ...(resource.note ? { note: resource.note } : {}),
  };
}

/** A search's `type`, as Civitai's model types name it. */
const civitaiTypes = { lora: "LORA", checkpoint: "Checkpoint" };

/** Profiles here whose family the base model names. */
const fitting = (families: string[], profiles: LookupProfile[]) =>
  profiles
    .filter((profile) => profile.ready !== false && families.includes(profile.family))
    .map((profile) => profile.id)
    .slice(0, 8);

function loraFits(families: string[], profiles: LookupProfile[], targets: (Target | null)[]) {
  const matches = [];
  const unverified = [];
  for (const profile of profiles) {
    const backends = profile.backendOptions?.length
      ? profile.backendOptions
          .filter((option) => option.ready !== false)
          .map(({ profile }) => profile)
      : [profile];
    let match = false;
    let uncertain = false;
    for (const backend of backends) {
      if (!backend) continue;
      const modes = Object.values(backend.imageModes || {}).map((mode) => ({
        ...backend,
        ...mode,
      }));
      for (const variant of [backend, ...modes]) {
        if (variant.capabilities?.lora === false) continue;
        for (const target of targets) {
          if (target?.hidden || ["acceleration", "supporting"].includes(target?.role || ""))
            continue;
          if (variant.loraAdapter === "radiance-tags-v1" && target?.unavailableReason) continue;
          const fit = loraCompatibility({ families, ...target }, variant);
          if (fit === "fits" && target?.compatibility) match = true;
          else if (fit !== "other") uncertain = true;
        }
      }
    }
    if (match) matches.push(profile.id);
    else if (uncertain) unverified.push(profile.id);
  }
  return { profiles: matches.slice(0, 8), unverifiedProfiles: unverified.slice(0, 8) };
}

/**
 * Looks up a link or a search without importing it.
 *   json(path)              Civitai REST (civitai/access.ts civitaiJson)
 *   hfRequest(url, init)    Hugging Face (hf-access.ts hfFetch)
 *   inspect(want)           whether a file is installed (library/routes.ts inspectInstalled)
 *   families(baseModel)     families a base model names (lora/info.ts familiesFromMetadata)
 *   profiles()              ready profiles with their resolved LoRA bases and modes
 *   adapter(want)           matching catalogue metadata for an exact file
 */
export async function lookupLibrary(
  {
    url = "",
    query = "",
    type = "",
    baseModel = "",
  }: {
    url?: string;
    query?: string;
    type?: "" | keyof typeof civitaiTypes;
    baseModel?: string;
  } = {},
  {
    json,
    hfRequest,
    inspect,
    families = () => [],
    profiles = async () => [],
    adapter = () => null,
  }: LookupDependencies,
) {
  const ready = await profiles().catch(() => []);
  const fit = (baseModel: string, type?: string, resources: { want: Want }[] = []) => {
    const named = baseModel ? families(baseModel) : [];
    const files = resources.filter(({ want }) => want.folder === "loras");
    if (type?.toLowerCase() === "lora" || files.length) {
      const targets = files.length ? files.map(({ want }) => adapter(want)) : [null];
      return { families: named, ...loraFits(named, ready, targets) };
    }
    return { families: named, profiles: fitting(named, ready) };
  };
  if (!url) {
    const words = String(query || "")
      .trim()
      .slice(0, 120);
    if (!words) throw new Error("Pass a Civitai or Hugging Face link, or a query.");
    // Civitai narrows a search by model type (LORA, Checkpoint) and base model (such as "Flux.1 D").
    const search = new URLSearchParams({ limit: String(maxSearchResults), query: words });
    if (type) search.set("types", civitaiTypes[type]);
    if (baseModel) search.set("baseModels", String(baseModel).trim().slice(0, 80));
    const found = (await json(`models?${search}`)) as { items?: LookupModel[] } | null;
    const models = (Array.isArray(found?.items) ? found.items : []).slice(0, maxSearchResults);
    return {
      query: words,
      results: models.map((model) => ({
        provider: "civitai",
        modelId: model.id,
        title: String(model.name || model.id),
        type: String(model.type || ""),
        uncensored: civitaiUncensored(model),
        licence: civitaiLicence(model),
        links: civitaiLinks(model.id),
        versions: (Array.isArray(model.modelVersions) ? model.modelVersions : [])
          .slice(0, 4)
          .map((version) => {
            const availability = civitaiAvailability({ ...version, model });
            return {
              versionId: version.id,
              name: String(version.name || version.id),
              baseModel: String(version.baseModel || ""),
              // The version's own link, which Import takes.
              links: civitaiLinks(model.id, version.id),
              available: availability.available,
              ...(availability.available
                ? {}
                : { reason: availability.reason, note: availability.note }),
              ...fit(
                String(version.baseModel || ""),
                model.type,
                model.type?.toLowerCase() === "lora"
                  ? (version.files || []).map((file) => ({
                      want: {
                        folder: "loras",
                        file: file.name,
                        sha256: file.hashes?.SHA256?.toLowerCase(),
                      },
                    }))
                  : [],
              ),
            };
          }),
      })),
    };
  }
  const kind = detectLink(url);
  if (kind === "civitai-image")
    throw new Error("That is a Civitai image: Import it to read its settings and files.");
  if (kind === "civitai-model") {
    // One fetch of the model serves both its version list and the chosen version's files.
    const cache = new Map<string, ReturnType<typeof civitaiJson>>();
    const cached = (pathname: string) => {
      const existing = cache.get(pathname);
      if (existing) return existing;
      const pending = json(pathname);
      cache.set(pathname, pending);
      return pending;
    };
    const { id } = civitaiLink(url, "models");
    const [rawModel, resolved] = await Promise.all([
      cached(`models/${id}`),
      resolveCivitaiModel(url, { json: cached }),
    ]);
    const model = rawModel as LookupModel;
    const chosen = resolved.resources[0]?.want?.source?.versionId;
    return {
      provider: "civitai",
      modelId: id,
      title: resolved.title,
      type: resolved.type,
      baseModel: resolved.baseModel,
      uncensored: resolved.uncensored,
      links: resolved.links,
      licence: civitaiLicence(model),
      ...fit(resolved.baseModel, resolved.type, resolved.resources),
      versions: (Array.isArray(model?.modelVersions) ? model.modelVersions : [])
        .slice(0, maxVersions)
        .map((version) => {
          const availability = civitaiAvailability({ ...version, model });
          return {
            versionId: version.id,
            name: String(version.name || version.id),
            baseModel: String(version.baseModel || ""),
            current: version.id === chosen,
            available: availability.available,
            ...(availability.available
              ? {}
              : { reason: availability.reason, note: availability.note }),
          };
        }),
      files: await Promise.all(resolved.resources.map((resource) => lookupFile(resource, inspect))),
    };
  }
  const resolved = await resolveHuggingFace(url, { request: hfRequest });
  return {
    provider: "hf",
    title: resolved.title,
    version: resolved.version,
    type: resolved.type,
    baseModel: resolved.baseModel,
    uncensored: resolved.uncensored,
    links: resolved.links,
    gated: resolved.gated,
    ...fit(resolved.baseModel, resolved.type, resolved.resources),
    files: await Promise.all(resolved.resources.map((resource) => lookupFile(resource, inspect))),
  };
}

const workerFolders: Record<string, string[]> = {
  diffusion_models: ["diffusion_models", "unet"],
  text_encoders: ["text_encoders", "clip"],
};

/**
 * Where model files live: `inventory()` is the worker's cached inventory (worker-models.ts
 * workerInventory). With `key` (folder/file), where that one file sits.
 */
export function libraryPlacement(
  { key = "" } = {},
  { inventory }: { inventory: () => Partial<ReturnType<typeof workerInventory>> },
) {
  const target = key ? splitCatalogueKey(key) : null;
  if (
    target &&
    (!Object.hasOwn(catalogueKinds, target.folder) ||
      !target.file ||
      target.file.split("/").some((part) => !part || part === ".."))
  )
    throw new Error("A key is folder/file in a model folder, such as loras/glow.safetensors.");
  const names = target ? workerFolders[target.folder] || [target.folder] : [];
  const { files = [], paused = [], space = {}, writable = false } = inventory();
  const file = target
    ? files.find((item) => names.some((folder) => item.path === `${folder}/${target.file}`))
    : null;
  const counts: Record<string, number> = {};
  for (const item of files) {
    const folder = String(item.path || "").split("/")[0];
    counts[folder] = (counts[folder] || 0) + 1;
  }
  return {
    storage: "worker",
    writable,
    space,
    files: counts,
    paused: paused.length,
    ...(target
      ? {
          file: file
            ? { key, found: true, path: file.path, bytes: file.size || 0 }
            : { key, found: false },
        }
      : {}),
  };
}
