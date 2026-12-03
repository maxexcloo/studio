import { isCloudProfile, profileForRun } from "../shared/profiles.ts";
import { type AccountIdentity, ownedQuery, recordBelongsToRequest } from "./account-ownership.ts";
import { downscaleReferences } from "./assistant-routes.ts";
import { families } from "./family-catalogue.js";
import { eachGalleryItem } from "./gallery/store.js";
import { loraInfos } from "./lora/info.js";
import { accountMayUseLoras, loraAllowed, modelsForAccount } from "./model/catalogue.js";
import { livePrompting } from "./profile/store.js";
import { bytesForReferenceAccount, captionForReferenceAccount } from "./references.ts";
import { logWarning } from "./runtime/crash-log.ts";
import { defaultWorkerId } from "./workers.ts";

type AccountRequest = { studioAccount?: AccountIdentity };
type Profile = {
  id: string;
  family: string;
  kind?: string;
  label: string;
  provider?: string;
  ready?: boolean;
  backend?: string;
  backendOptions?: { id: string; profile?: Profile; ready?: boolean }[];
  editReferences?: boolean;
  mediaInputs?: unknown[];
  capabilities: Record<string, boolean>;
  defaults: Record<string, string | number>;
  options?: Record<string, string[]>;
  imageModes?: { reference?: Partial<Profile> };
};
type LikedItem = {
  ownerId?: string;
  prompt?: string;
  settings?: { profileId?: string; loras?: ({ name?: string } | null)[] };
};

/**
 * What the prompt assistant reads for an account: its profiles, their prompting guides, its LoRAs,
 * its liked prompts and reference images. `catalogueModels` and `installedLoras` are
 * model/catalogue.js's.
 */
export function createAssistantContext({
  catalogueModels,
  installedLoras,
}: {
  catalogueModels: () => Promise<{ profiles?: Profile[] }>;
  installedLoras: () => Promise<string[]>;
}) {
  const guides = (() => {
    try {
      return livePrompting();
    } catch (error) {
      logWarning(`The prompt assistant has no guides: ${(error as Error).message}`);
      return () => null;
    }
  })();
  const profiles = async (req: AccountRequest): Promise<Profile[]> => {
    try {
      return modelsForAccount(await catalogueModels(), req).profiles || [];
    } catch {
      return [];
    }
  };
  const loras = async (req: AccountRequest, available?: string[]) => {
    if (!accountMayUseLoras(req)) return [];
    try {
      const names = (available ?? (await installedLoras())).filter(loraAllowed(req.studioAccount));
      const infos = (await loraInfos(defaultWorkerId(), names)) as Record<
        string,
        { families: string[]; triggers: string[] } | undefined
      >;
      return names.map((name) => ({ name, info: infos[name] || { families: [], triggers: [] } }));
    } catch {
      return [];
    }
  };
  const guide = (profile: Profile) => {
    try {
      return guides(profile);
    } catch {
      return null;
    }
  };
  // The account's newest liked prompts on the same family, and their LoRAs.
  const liked = async (req: AccountRequest, profile: Profile, limit = 6) => {
    const families = new Map((await profiles(req)).map((item) => [item.id, item.family]));
    const same = (id?: string) =>
      id === profile.id || (id && profile.family && families.get(id) === profile.family);
    const examples: string[] = [];
    const adapters = new Set<string>();
    const gallery: Iterable<LikedItem> = eachGalleryItem({
      ...ownedQuery(req.studioAccount),
      rating: "liked",
      status: "done",
    });
    for (const item of gallery) {
      const { prompt } = item;
      if (prompt && recordBelongsToRequest(item, req) && same(item.settings?.profileId)) {
        examples.push(prompt);
        for (const lora of item.settings?.loras || []) if (lora?.name) adapters.add(lora.name);
      }
      if (examples.length === limit) break;
    }
    return {
      examples,
      loras: [...adapters],
    };
  };
  /** A reference image as the text model reads it ({ mime, data }, downscaled), or null. */
  async function image(account: AccountIdentity, id?: string) {
    if (!id) return null;
    const reference = await bytesForReferenceAccount(account, id);
    const [downscaled] = await downscaleReferences([
      `data:${reference.mime};base64,${reference.buffer.toString("base64")}`,
    ]);
    return downscaled || null;
  }
  /** What a reference image shows in words (its gallery caption), for a writer that can't see it; or "". */
  const caption = (account: AccountIdentity, id?: string) =>
    id ? captionForReferenceAccount(account, id) : "";
  /**
   * The prompt guide for a result's profile or a selected editor's reference mode.
   */
  async function target(account: AccountIdentity, profileId: string, edit = false) {
    const listed = (await profiles({ studioAccount: account })).find(
      (item) => item.id === profileId,
    );
    if (!listed) return null;
    const selected = edit ? profileForRun(listed, true)! : listed;
    if (
      edit &&
      (selected.kind !== "image" ||
        selected.ready === false ||
        !(
          selected.mediaInputs?.length ||
          selected.capabilities?.img2img ||
          selected.capabilities?.imageInput
        ))
    )
      return null;
    const mode = edit && selected.imageModes?.reference;
    const profile = mode ? { ...selected, ...mode } : selected;
    const familyId = String(profile.family || "").replaceAll("-", "_") as keyof typeof families;
    const family = families[familyId] as { references?: number; img2img?: boolean } | undefined;
    const edits =
      isCloudProfile(profile) || profile.editReferences || family?.references
        ? "instruction"
        : edit || family?.img2img
          ? "description"
          : undefined;
    return {
      label: profile.label || profile.id,
      guide: guide(profile),
      ...(edits ? { edits } : {}),
    };
  }
  return { caption, guide, image, liked, loras, profiles, target };
}
