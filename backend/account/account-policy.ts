/**
 * Pure account and access-profile policy shared by the account store and routes.
 * Keep identifiers server-owned: request payloads may name a profile, never a
 * user ID or storage path.
 *
 * Cloud (provider-backed) profiles are not granted one by one: the Cloud Models
 * feature grants them all.
 *
 * A generation profile marked `uncensored` needs the Uncensored Models feature on top of its
 * grant. The prompt assistant's Uncensored preset needs Uncensored Models too, whatever profile is selected,
 * and its own prompt ideas, suggestions and proposed changes are worded explicitly only with it.
 * `allModels` grants every local profile, including ones added later.
 *
 * Any account may turn the LoRAs and Uncensored Models it has off for itself
 * (account-preferences.ts); its effective features are then off everywhere they apply. For an
 * administrator this narrows only its own use: administration (profile and catalogue editing, the
 * Library) does not go through these checks.
 */
import { isCloudProfile } from "../../shared/profiles.ts";
import { defaultTextSide } from "../domain/generation-defaults.ts";
import type { PromptWriter } from "../domain/taste.ts";

export const accountRoles = Object.freeze({ administrator: "administrator", user: "user" });

/**
 * What varies between groups beyond their models. Everything else (generation, references, the
 * gallery, prompt history and upscaling) comes with an account. Characters gates People
 * (cards.ts) and the `character` generate takes. Prompt Assistant gates every text
 * the assistant writes for a person (Improve, Ask for a Change, Suggestions, prompt ideas, Animate's
 * themes, negative and LoRA suggestions, suggested prompts).
 */
export const accessFeatures = Object.freeze([
  "characters",
  "cloudModels",
  "dream",
  "loras",
  "promptAssistant",
  "uncensoredModels",
] as const);
type AccessFeature = (typeof accessFeatures)[number];
type Features = Record<AccessFeature, boolean>;

// On unless a group turns them off, so groups saved before these existed keep them.
const defaultOnFeatures = new Set<AccessFeature>(["characters", "dream", "promptAssistant"]);
const featuresFor = (enabled: (feature: AccessFeature) => boolean): Features =>
  Object.fromEntries(accessFeatures.map((feature) => [feature, enabled(feature)])) as Features;

const keyPattern = /^[a-z0-9][a-z0-9:-]{0,127}$/;

export function validAccountKey(value: unknown): value is string {
  return typeof value === "string" && keyPattern.test(value);
}

type StoredProfile = {
  id?: unknown;
  name?: unknown;
  generationProfiles?: unknown;
  allModels?: unknown;
  features?: Partial<Record<AccessFeature, unknown>>;
};

/** Without an availability list, keep the stored grants: discovery and execution recheck each profile. */
export function normaliseAccessProfile(
  profile?: StoredProfile | null,
  availableProfiles: readonly string[] | null = null,
) {
  const names = Array.isArray(availableProfiles)
    ? new Set(availableProfiles.filter((name) => typeof name === "string" && name.trim()))
    : null;
  const usable = (name: unknown): name is string =>
    typeof name === "string" &&
    Boolean(name.trim()) &&
    name.length <= 256 &&
    (!names || names.has(name));
  const selected = Array.isArray(profile?.generationProfiles)
    ? [...new Set(profile.generationProfiles.filter(usable))]
    : [];
  const features = featuresFor((feature) =>
    defaultOnFeatures.has(feature)
      ? profile?.features?.[feature] !== false
      : profile?.features?.[feature] === true,
  );
  return {
    id: validAccountKey(profile?.id) ? profile.id : "",
    name: String(profile?.name || "")
      .trim()
      .slice(0, 80),
    generationProfiles: selected,
    allModels: profile?.allModels === true,
    features,
  };
}

/** Features an account may turn off for itself, among those its role or group grants. */
export const personalFeatures = Object.freeze(["loras", "uncensoredModels"] as const);
type PersonalPreferences = Partial<Record<(typeof personalFeatures)[number], boolean>>;
const narrowed = (features: Features, preferences: PersonalPreferences): Features => ({
  ...features,
  ...Object.fromEntries(
    personalFeatures.map((feature) => [
      feature,
      features[feature] && preferences[feature] !== false,
    ]),
  ),
});

type PolicyAccount = {
  id: string;
  role: string;
  disabled?: boolean;
  accessProfileId?: string;
};
type AccountAccess =
  | {
      authenticated: false;
      userId?: never;
      reason: "disabled" | "anonymous" | "profile-unassigned";
    }
  | {
      authenticated: true;
      userId: string;
      role: (typeof accountRoles)[keyof typeof accountRoles];
      generationProfiles: string[];
      allModels?: boolean;
      features: Features;
    };

export function effectiveAccountAccess(
  account: PolicyAccount | null | undefined,
  profiles: Record<string, StoredProfile> | null | undefined,
  availableProfiles: readonly string[] | null = null,
  preferences: PersonalPreferences = {},
): AccountAccess {
  if (!account || account.disabled === true)
    return { authenticated: false, reason: account ? "disabled" : "anonymous" };
  if (account.role === accountRoles.administrator) {
    return {
      authenticated: true,
      userId: account.id,
      role: accountRoles.administrator,
      generationProfiles: [...new Set(availableProfiles || [])],
      features: narrowed(
        featuresFor(() => true),
        preferences,
      ),
    };
  }
  const profile = profiles?.[account.accessProfileId!];
  if (!profile) return { authenticated: false, reason: "profile-unassigned" };
  const safe = normaliseAccessProfile(
    { ...profile, id: account.accessProfileId },
    availableProfiles,
  );
  return {
    authenticated: true,
    userId: account.id,
    role: accountRoles.user,
    generationProfiles: safe.generationProfiles,
    allModels: safe.allModels,
    features: narrowed(safe.features, preferences),
  };
}

type AccessScope =
  | {
      authenticated?: boolean;
      allModels?: boolean;
      features?: Partial<Record<string, boolean>>;
      generationProfiles?: readonly string[];
      role?: string;
    }
  | null
  | undefined;

type GenerationProfile = NonNullable<Parameters<typeof isCloudProfile>[0]> & {
  id?: string;
  aiDrafted?: boolean;
  uncensored?: boolean;
};

/**
 * Pass the profile itself (its id, family and `uncensored` marker) so cloud and uncensored profiles follow
 * their features; a bare id is checked as an unmarked local profile.
 */
export function mayUseGenerationProfile(
  access: AccessScope,
  profile: string | GenerationProfile | null | undefined,
) {
  if (!access?.authenticated) return false;
  const id = typeof profile === "string" ? profile : profile?.id;
  const features = access.features!;
  if (
    typeof profile === "object" &&
    profile?.uncensored === true &&
    features.uncensoredModels !== true
  )
    return false;
  const cloud = isCloudProfile(typeof profile === "string" ? { id: profile } : profile);
  if (access.role === accountRoles.administrator) return !cloud || features.cloudModels;
  // An AI-drafted profile is live for administrators only until one approves it.
  if (typeof profile === "object" && profile?.aiDrafted === true) return false;
  if (cloud) return features.cloudModels === true;
  return access.allModels === true || (id !== undefined && access.generationProfiles!.includes(id));
}

/** An administrator that hasn't turned anything off for itself, so every profile check would pass. */
export function hasFullAccess(access: AccessScope) {
  return (
    access?.role === accountRoles.administrator &&
    accessFeatures.every((feature) => access.features?.[feature] === true)
  );
}

export function mayUseFeature(access: AccessScope, feature: string) {
  return Boolean(access?.authenticated && access.features?.[feature] === true);
}

/**
 * What an account's text work asks the assistant for (assistant.ts `modelFor`): whether it may use
 * uncensored models (Uncensored Models in its effective access). Studio's default text profile
 * decides where it runs. `access` is undefined only in single-user mode, which has every feature.
 */
export const promptWriter = (access: AccessScope): PromptWriter => ({
  side: defaultTextSide(),
  uncensored: access === undefined || mayUseFeature(access, "uncensoredModels"),
});

export function visibleGenerationProfiles<T extends GenerationProfile>(
  profiles: readonly T[],
  access: AccessScope,
): T[] {
  if (!access?.authenticated) return [];
  return profiles.filter((profile) => mayUseGenerationProfile(access, profile));
}

/**
 * The User access profile Studio adds when absent, the default for new accounts until an
 * administrator picks another: every local model except uncensored ones, Characters, Dream and the
 * prompt assistant, no cloud models and no LoRAs. Once added it is an ordinary access profile. Administrators have full access
 * by role.
 */
export const builtInAccessProfile = Object.freeze({
  id: "user",
  name: "User",
  generationProfiles: [],
  allModels: true,
  features: featuresFor((feature) => defaultOnFeatures.has(feature)),
});
