import type { MediaItem, Rating } from "../../shared/media.ts";
import {
  type Models,
  isCloudProfile,
  loraRejection,
  modelKeyName,
  profileForRun,
  profileOnBackend,
  withReferenceMode,
} from "../../shared/profiles.ts";
import type { LoraInfo } from "../lora/catalogue.ts";
import type { ModelProfile } from "../model/models.ts";
import { step } from "../runtime/event-loop.ts";
import { resolveLoraName } from "./controls.ts";
import type { McpMedia } from "./media.ts";
import { choicePool, chooseProfile, type mcpTiers } from "./tiers.ts";

type Catalogue = Omit<Models, "profiles" | "defaultNotes"> & {
  profiles?: ModelProfile[];
  defaultNotes?: Record<string, string | undefined>;
};
type LoraInfos = Record<string, LoraInfo>;
type ChoiceOptions = {
  kind?: string;
  tier?: (typeof mcpTiers)[number];
  references?: number;
  loras?: { name: string; strength?: number }[];
  cloud?: boolean;
  eligible?: (profile: ModelProfile) => boolean;
};
type CatalogueMedia = Pick<
  McpMedia,
  "cloudHeld" | "profileGeneration" | "profileTtl" | "prompting" | "request"
> & {
  profileRequests: Map<string, Promise<Catalogue>>;
  profileCache: Map<string, { at: number; models: Catalogue }>;
  loraCache: Map<string, { at: number; loras: LoraInfos }>;
  catalogue: typeof catalogue;
  choices: typeof choices;
  loraInfos: typeof loraInfos;
  profileNames: typeof profileNames;
  profileWithPrompting: typeof profileWithPrompting;
  profiles: typeof profiles;
  runProfile: typeof runProfile;
};

/** Forget every cached catalogue when the studio's model list changes. */
export function invalidateProfiles(this: CatalogueMedia) {
  this.profileGeneration++;
  this.profileCache.clear();
}
/**
 * A lookup from profile id to its short name, as its label reads before the first ' · ', or ""
 * for a profile the catalogue no longer has.
 */
export async function profileNames(this: CatalogueMedia, owner: string) {
  const profiles = await this.catalogue(owner).then(
    (models) => models.profiles || [],
    () => [],
  );
  const names = new Map(
    profiles.map((profile) => [
      profile.id,
      String(profile.displayName || profile.label || "")
        .split(/\s*·\s*/)[0]
        .trim(),
    ]),
  );
  return (id?: string) => names.get(id ?? "") || "";
}
/** A gallery item's readable model: its profile's short name, else what the item recorded, read as words. */
export async function itemModels(this: CatalogueMedia, owner: string) {
  const named = await this.profileNames(owner);
  return (
    item: Pick<MediaItem, "model"> & { settings?: { modelName?: string; profileId?: string } },
  ) => {
    const recorded = item.settings?.modelName || item.model || item.settings?.profileId;
    return named(item.settings?.profileId) || (recorded ? modelKeyName(recorded) : undefined);
  };
}
export async function profiles(
  this: CatalogueMedia,
  kind = "all",
  owner = "",
): Promise<ModelProfile[]> {
  const models = await this.catalogue(owner);
  return (models.profiles || [])
    .filter((profile) => profile.ready !== false && (kind === "all" || profile.kind === kind))
    .map((listed) => this.profileWithPrompting(listed));
}
export function profileWithPrompting(this: CatalogueMedia, listed: ModelProfile): ModelProfile {
  // Each profile and image mode carries its guide merged with its own fields (mcp/prompting.ts).
  const profile = { ...listed, ...listed.imageModes?.generate };
  const imageModes =
    profile.imageModes &&
    Object.fromEntries(
      Object.entries(profile.imageModes).map(([name, mode]) => [
        name,
        mode?.prompting
          ? { ...mode, prompting: this.prompting({ ...profile, prompting: mode.prompting }) }
          : mode,
      ]),
    );
  const prompting = this.prompting(profile);
  return {
    ...profile,
    ...(imageModes ? { imageModes } : {}),
    ...(prompting ? { prompting } : {}),
  };
}
export function profileForBackend(
  this: CatalogueMedia,
  profile: ModelProfile | undefined,
  backend?: string,
): ModelProfile | undefined {
  const run = profileOnBackend(profile, backend);
  return run === profile ? profile : this.profileWithPrompting(run!);
}
/**
 * The profile a run uses: a combined profile's backend for a run with or without references and
 * LoRAs (runBackend), whose own sizes, slots and defaults then apply.
 */
export function runProfile(
  this: CatalogueMedia,
  profile: ModelProfile,
  { references = false, loras = false } = {},
): ModelProfile {
  const run = profileForRun(profile, references, loras);
  return run === profile ? profile : this.profileWithPrompting(run!);
}
/**
 * The profile Generate uses for a kind and optional tier when no profile_id is given; access rules apply upstream.
 * Cloud (Grok) profiles join when the user asked for the cloud (`cloud`) or the account's default is one: its
 * Images or Videos preference is Cloud, or no local profile can run (model/catalogue.ts withPreferredDefaults,
 * whose note the pick carries). Otherwise a local profile whose worker is Offline or Stopped is still chosen:
 * its jobs wait in the queue until a worker is back.
 */
export async function choose(this: CatalogueMedia, owner: string, options: ChoiceOptions = {}) {
  const { profile, note } = await this.choices(owner, options);
  return { profile, note };
}
/**
 * The profiles choose() picks from (`pool`), its usual pick (`profile`), so Generate can pick by the request,
 * and `note`, to pass on, where that pick is a default that gave way to the other side.
 */
export async function choices(
  this: CatalogueMedia,
  owner: string,
  { kind = "image", tier, references = 0, loras = [], cloud = false, eligible }: ChoiceOptions = {},
) {
  const models = await this.catalogue(owner);
  const listed = await this.profiles(kind, owner);
  const ready = eligible ? listed.filter(eligible) : listed;
  if (eligible && listed.length && !ready.length)
    throw new Error("No available model offers the requested controls.");
  const editId = references && kind === "image" ? models.defaults?.editModel : "";
  const defaultId = ready.some((profile) => profile.id === editId)
    ? editId
    : models.defaults?.[kind === "video" ? "videoModel" : "imageModel"];
  const defaultSide = isCloudProfile(ready.find((profile) => profile.id === defaultId));
  // Near the cloud's usage limit a cloud default gives way to a local profile; asked for, it still runs.
  const held =
    (cloud || defaultSide) &&
    ready.some((profile) => !isCloudProfile(profile)) &&
    (await this.cloudHeld());
  const cloudDefault = defaultSide && !held;
  let profiles = ready;
  if (!cloud && !cloudDefault) {
    profiles = ready.filter((profile) => !isCloudProfile(profile));
    if (!profiles.length && ready.length)
      throw new Error(
        `No local ${kind} profile is available to this account; Cloud is, if the user asks for it. Tell the user.`,
      );
  }
  if (loras.length) {
    // Named LoRAs narrow the choice to profiles that can use every one of them; where none can,
    // the usual pick maps or leaves them out as it queues (prepareLoras).
    const infos = await this.loraInfos(owner);
    const usable = (listed: ModelProfile) => {
      const backend = this.runProfile(listed, { references: Boolean(references), loras: true });
      const profile = references ? withReferenceMode(backend) : backend;
      return (
        profile.capabilities?.lora !== false &&
        loras.every(({ name }) => {
          const file = resolveLoraName(profile, name);
          return (
            file &&
            !["acceleration", "supporting"].includes(infos[file]?.role ?? "") &&
            !(profile.loraAdapter === "radiance-tags-v1" && infos[file]?.unavailableReason) &&
            !loraRejection(infos[file], profile)
          );
        })
      );
    };
    if (profiles.some(usable)) profiles = profiles.filter(usable);
  }
  const options = { kind, tier, references, defaultId };
  const profile = chooseProfile(profiles, options);
  // The default's note holds for any pick on its side.
  const note = held
    ? `Grok is near its weekly usage limit, so ${isCloudProfile(profile) ? "this still uses it as asked" : "this runs locally"}.`
    : isCloudProfile(profile) === cloudDefault
      ? models.defaultNotes?.[kind]
      : "";
  return {
    pool: choicePool(profiles, options),
    profile,
    note: note ? `${note} Tell the user. ` : "",
  };
}
export async function catalogue(this: CatalogueMedia, owner = ""): Promise<Catalogue> {
  // Each owner's catalogue is kept separately: accounts may see different profiles and LoRAs.
  // Once a minute old it is read again in the background while the last copy answers, so only
  // an owner's first call, or one after the model list changed, waits for the read.
  const cached = this.profileCache.get(owner);
  const stale = !cached || Date.now() - cached.at >= (this.profileTtl ?? 60000);
  // Concurrent submissions share discovery; do not queue repeated catalogue scans.
  if (stale && !this.profileRequests.has(owner)) {
    const generation = this.profileGeneration;
    const pending = this.request("GET", "/api/models?cached=1", undefined, owner)
      .then((result: Catalogue) => {
        // A scan that overlapped a model-list change is used once but not cached.
        if (this.profileGeneration === generation) {
          if (this.profileCache.size >= 4096)
            this.profileCache.delete(this.profileCache.keys().next().value!);
          this.profileCache.set(owner, { at: Date.now(), models: result });
        }
        return result;
      })
      .finally(() => this.profileRequests.delete(owner));
    this.profileRequests.set(owner, pending);
    if (cached) pending.catch(() => null);
  }
  if (cached) return cached.models;
  return step("catalogue", () => this.profileRequests.get(owner)!);
}
/** The studio LoRA picker's metadata for this account, briefly cached; access rules apply upstream. */
export async function loraInfos(this: CatalogueMedia, owner = ""): Promise<LoraInfos> {
  const cached = this.loraCache.get(owner);
  if (cached && Date.now() - cached.at < 60000) return cached.loras;
  try {
    const { loras = {} }: { loras?: LoraInfos } = await this.request(
      "GET",
      "/api/loras/info",
      undefined,
      owner,
    );
    if (this.loraCache.size >= 256) this.loraCache.delete(this.loraCache.keys().next().value!);
    this.loraCache.set(owner, { at: Date.now(), loras });
    return loras;
  } catch {
    return {};
  }
}
/** The account's likes and dislikes per LoRA file, which order every LoRA list. */
export async function loraRatings(
  this: CatalogueMedia,
  owner = "",
): Promise<Record<string, Rating>> {
  try {
    const { library } = await this.request("GET", "/api/loras/library", undefined, owner);
    return library?.ratings || {};
  } catch {
    return {};
  }
}
