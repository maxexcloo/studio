import { guidingRoles, isCloudProfile, pictureSlots } from "./profiles.ts";

/**
 * The characters an account keeps (backend/characters/cards.ts stores them per account): a name, its lasting
 * looks and 1–4 reference images, the first its primary.
 */
export const maxCharacterImages = 4;
export const maxCardName = 60;
// Long enough for a detailed character, such as an owner's ~600-character body and face.
export const maxCardDescription = 1000;
export const maxCards = 200;
/** How much backstory or scene notes an MCP chat's context keeps for Studio's prompt writers. */
export const maxContextNotes = 2000;
export const cardsOff = "People are off for this account.";
/** The named subjects an MCP chat says its results show. */
export type ResultContext = Partial<
  Record<"character" | "outfit" | "scene", { name: string; description?: string }>
> & {
  series?: string;
  /** Backstory or scene notes for Studio's prompt writers. */
  notes?: string;
};
/**
 * How many of a character's images a draft places: its first. The run adds the others after it
 * where the profile's reference stack has room (backend/characters/cards.ts characterReferences).
 */
export const characterImages = 1;

export interface Character {
  id: string;
  name: string;
  description: string;
  /** Account-owned reference asset IDs (backend/reference/references.ts), the primary first. */
  referenceIds: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Whether a profile keeps a character's identity in new scenes: it edits with its references (a
 * cloud model, or a family such as Qwen-Image, FLUX.2 or MOSS). Elsewhere a reference is an img2img
 * start image whose pose and layout carry over.
 */
export const editsReferences = (profile: {
  id?: string;
  family?: string;
  provider?: string;
  editReferences?: boolean;
}) => profile.editReferences === true || isCloudProfile(profile);

/** Whether a character's image keeps its face on a profile: it takes references and edits with them. */
export const keepsIdentity = (
  profile: Parameters<typeof editsReferences>[0] & {
    mediaInputs?: { id: string; role?: string }[];
  },
) => Boolean(profile.mediaInputs?.length && editsReferences(profile));

/**
 * The reference slot a profile's result is drawn from (img2img), if any: its start slot (else its
 * first) on a profile that doesn't edit with its references, unless that slot only guides
 * (a guiding role from shared/profiles.ts).
 */
export function startImageSlot(profile: {
  id?: string;
  family?: string;
  provider?: string;
  editReferences?: boolean;
  mediaInputs?: { id: string; role?: string; kind?: string }[];
}) {
  const slots = pictureSlots(profile.mediaInputs);
  const slot = slots.find((input) => input.role === "start") || slots[0];
  if (!slot || editsReferences(profile) || Object.hasOwn(guidingRoles, slot.role || "")) return;
  return slot.id;
}

/**
 * The profiles a character goes to, best first: those of a family that keeps a face, hair and
 * build across new outfits and scenes (the catalogue's `keepsCharacters`), then any other that
 * edits with references; `preferred` ids lead within each. Never an img2img-only profile.
 */
export function characterProfiles<
  P extends {
    id: string;
    family?: string;
    provider?: string;
    editReferences?: boolean;
    keepsCharacters?: boolean;
    mediaInputs?: { id: string; role?: string }[];
  },
>(profiles: P[], preferred: (string | undefined)[] = []) {
  const rank = (profile: P) => {
    const at = preferred.indexOf(profile.id);
    return (profile.keepsCharacters ? 0 : 1000) + (at < 0 ? 999 : at);
  };
  return profiles.filter(keepsIdentity).sort((left, right) => rank(left) - rank(right));
}

/**
 * What leads a prompt for a character, with its description verbatim: the reference image names
 * the person and the description adds lasting looks, so the prompt after it only sets the outfit
 * and scene, naming its `images` in the plural when the run sends several, or by number (1-based,
 * in the run's order) where several characters share it. Without the image (`fromImage` false)
 * the description alone leads.
 */
export function characterLead(
  description: string,
  fromImage = true,
  images: number | number[] = 1,
) {
  const looks = description.trim().replace(/[\s.,;:]+$/, "");
  if (!fromImage) return looks && `${looks}.`;
  const source = Array.isArray(images)
    ? `reference image${images.length > 1 ? "s" : ""} ${images.slice(0, -1).join(", ")}${images.length > 1 ? " and " : ""}${images.at(-1)}`
    : `the reference image${images > 1 ? "s" : ""}`;
  return `The person from ${source}${looks ? `, ${looks},` : ""} with the same face, hair and build.`;
}

/**
 * The people a prompt names as `@Name`, in any case, each with where its mentions stand, in the
 * order first named. A name ends at a character that can't continue a word, and the longest name
 * wins where one starts another ("@Ann" and "@Anna").
 */
export function characterMentions<C extends { name: string }>(prompt: string, characters: C[]) {
  const longestFirst = [...characters].sort((a, b) => b.name.length - a.name.length);
  const found = new Map<C, { at: number; length: number }[]>();
  const lower = prompt.toLowerCase();
  for (let at = lower.indexOf("@"); at >= 0; at = lower.indexOf("@", at + 1)) {
    const character = longestFirst.find((each) => {
      const name = each.name.toLowerCase();
      return (
        name &&
        lower.startsWith(name, at + 1) &&
        !/[\p{L}\p{N}_]/u.test(lower[at + 1 + name.length] ?? "")
      );
    });
    if (!character) continue;
    found.set(character, [
      ...(found.get(character) ?? []),
      { at, length: character.name.length + 1 },
    ]);
  }
  return [...found].map(([character, mentions]) => ({ character, mentions }));
}
