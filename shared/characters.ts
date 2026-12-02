import { guidingRoles, isCloudProfile, pictureSlots } from "./profiles.ts";

/**
 * Cards an account keeps to shoot a series (backend/cards.js stores them per account, one document
 * per kind): a character (1–4 reference images and its lasting looks), an outfit (a description
 * and at most one image) and a scene (a description, a fixed layout, up to four images and its
 * approved camera angles). Outfit and scene images go to a model only behind `STUDIO_CARD_IMAGES`
 * (cardImageSlots).
 */
export const maxCharacterImages = 4;
export const maxCardName = 60;
// Long enough for a detailed character, such as an owner's ~600-character body and face.
export const maxCardDescription = 1000;
export const maxCards = 200;
/** How much backstory or scene notes an MCP chat's context keeps for Studio's prompt writers. */
export const maxContextNotes = 2000;
export const cardsOff = "Cards are off for this account.";
export const cardKinds = {
  characters: { name: "character", prefix: "chr", images: { min: 1, max: maxCharacterImages } },
  outfits: { name: "outfit", prefix: "out", images: { min: 0, max: 1 } },
  scenes: { name: "scene", prefix: "scn", images: { min: 0, max: 4 } },
} as const;
export type CardKind = keyof typeof cardKinds;
export type CardRating = "liked" | "disliked";
/** The named subjects an MCP chat says its results show. */
export type ResultContext = Partial<
  Record<(typeof cardKinds)[CardKind]["name"], { name: string; description?: string }>
> & {
  series?: string;
  /** Backstory or scene notes for Studio's prompt writers. */
  notes?: string;
};
/**
 * How many of a card's images a draft places: its first. The run adds the others after it where the
 * profile's reference stack has room (backend/character-sheets.js sheetReferences).
 */
export const characterImages = 1;

export interface Card {
  id: string;
  name: string;
  description: string;
  /** Account-owned reference asset IDs (backend/references.js), in slot order. */
  referenceIds: string[];
  createdAt: string;
  updatedAt: string;
  rating?: CardRating | null;
  /**
   * The comparison Generate References queued (backend/card-references.js): its pick joins the
   * card's images, and a character may wait on it without any.
   */
  candidates?: string;
}

/** A scene's approved camera angle: its name, the camera wording and the card image shot from it. */
export interface SceneAngle {
  name: string;
  camera: string;
  referenceId?: string;
}
export const maxSceneAngles = 6;
export const maxSceneCamera = 300;
export interface Scene extends Card {
  /** Where things stand in the place, in words that hold from any viewpoint. */
  layout?: string;
  angles?: SceneAngle[];
}

/**
 * A shot's place and camera from a scene card. An approved angle the `camera` names lends its
 * wording and its image. On a card with approved angles any other camera is a new viewpoint: no
 * image pins an approved one and the fixed layout alone keeps the place. A card without angles
 * sends its first image.
 */
export function sceneShot(
  card: Pick<Scene, "description" | "layout" | "angles" | "referenceIds">,
  camera = "",
) {
  const wanted = camera.trim().toLowerCase();
  const angle = wanted ? card.angles?.find(({ name }) => name.toLowerCase() === wanted) : undefined;
  const shot = { scene: card.description, layout: card.layout || "" };
  if (angle) return { ...shot, camera: angle.camera, image: angle.referenceId };
  if (card.angles?.length && wanted) return { ...shot, camera, image: undefined };
  return { ...shot, camera, image: card.referenceIds[0] };
}

export const compareCardLikes = (a: Pick<Card, "rating">, b: Pick<Card, "rating">) =>
  Number(b.rating === "liked") - Number(a.rating === "liked");

export const suggestedCards = <T extends Pick<Card, "rating">>(cards: readonly T[]) =>
  cards.filter((card) => card.rating !== "disliked").sort(compareCardLikes);
export const characterViewLabels = {
  portrait: "Neutral Portrait",
  threeQuarter: "Three-Quarter View",
  fullBody: "Full-Body View",
} as const;
export type CharacterView = keyof typeof characterViewLabels;
export const characterViews = Object.keys(characterViewLabels) as CharacterView[];
export const activeCharacterViewCandidates = (
  card: Pick<Character, "views" | "viewCandidates"> | undefined,
  views: Character["views"],
): NonNullable<Character["viewCandidates"]> =>
  Object.fromEntries(
    characterViews.flatMap((view) => {
      const comparison = card?.viewCandidates?.[view];
      return comparison && card?.views?.[view] === views?.[view] ? [[view, comparison]] : [];
    }),
  );
export const reservedCharacterViews = (
  views?: Character["views"],
  candidates?: Character["viewCandidates"],
) => characterViews.filter((view) => candidates?.[view] && !views?.[view]).length;

/** How many candidates Generate References draws, each with its own seed. */
export const referenceCandidates = 4;

/**
 * The prompt Generate References draws a card's candidates from, its description verbatim: a
 * character standing plainly against a plain background, so its face, hair and build read clearly;
 * an outfit on a mannequin, so no face comes with it; a scene empty of people.
 */
export function referencePrompt(
  kind: CardKind,
  description: string,
  view?: CharacterView,
  fromImage = false,
) {
  const text = description.trim().replace(/[\s.,;:]+$/, "");
  if (kind === "characters") {
    if (fromImage && view === "threeQuarter")
      return `Rephotograph the same person shown in the reference image with the camera 45 degrees off center. Their nose points toward the right edge of the frame, their far cheek is partly hidden and their near shoulder is closest to the camera. Frame them from the waist up. Preserve their facial features, hair and build. The subject is ${text}. Keep a neutral expression, simple fitted plain clothes, a plain light gray studio background and soft even lighting.`;
    const subject = fromImage ? `the same person shown in the reference image, ${text}` : text;
    const studio =
      "plain light gray studio background, soft even lighting, sharp focus." +
      (fromImage
        ? " Preserve the person's facial features, hair and build. Set the camera angle and framing to match this description."
        : "");
    if (view === "portrait")
      return `Head-and-shoulders reference photo of ${subject}, facing the camera with a neutral expression, ${studio}`;
    if (view === "threeQuarter")
      return `Waist-up reference photo of ${subject}, in simple fitted plain clothes, face and torso turned 45 degrees from straight-on to the camera with a neutral expression, ${studio}`;
    return `Full-body reference photo of ${subject}, in simple fitted plain clothes, standing upright facing the camera with arms relaxed at the sides and a neutral expression, ${studio}`;
  }
  if (kind === "outfits")
    return `Full-length product photo of an outfit on a mannequin: ${text}. The whole outfit in view, footwear included, plain light gray studio background, soft even lighting, sharp focus.`;
  return `Wide establishing shot of ${text}, empty of people, natural light, sharp focus.`;
}

/**
 * A character's own story beside its looks: shown on its card and never sent to a model, which
 * draws only the description.
 */
export const characterTraits = ["job", "backstory", "likes", "dislikes"] as const;
export type CharacterTrait = (typeof characterTraits)[number];
export const maxCharacterTrait = 500;
export const minCharacterAge = 1;
export const maxCharacterAge = 120;
/** How many characters one create_characters call makes (backend/mcp/generate.js). */
export const maxNewCharacters = 4;
export interface Character extends Card, Partial<Record<CharacterTrait, string>> {
  age?: number;
  /** Approved images, each pointing to an ID already in referenceIds. */
  views?: Partial<Record<CharacterView, string>>;
  viewCandidates?: Partial<Record<CharacterView, string>>;
  /** The portrait an MCP chat queued for a new card, until it becomes the card's first image. */
  portrait?: { jobId: string; sheet?: boolean };
  /** Make Sheet's job, then its panels once backend/character-sheets.js has split them. */
  sheet?: CharacterSheet;
}

/**
 * Make Sheet: a character design sheet, the card's first image redrawn as a neutral face, front,
 * side and back views, empty-handed (backend/character-sheets.js). Each panel is kept as an image of
 * the card by its role, and `sheet` is the whole sheet.
 */
export const sheetRoles = ["face", "front", "side", "back", "sheet"] as const;
export type SheetRole = (typeof sheetRoles)[number];
interface CharacterSheet {
  jobId: string;
  at: string;
  /** Account-owned reference asset IDs by role, once the sheet is split. */
  panels?: { role: SheetRole; referenceId: string }[];
  error?: string;
}

/**
 * The sheet view a prompt asks for, if it names one: a back view, a side view, a close-up of the
 * face or a full-body front view.
 */
export function sheetView(prompt: string): SheetRole | undefined {
  const text = prompt.toLowerCase();
  if (/\b(from behind|back view|rear view|facing away|seen from the back)\b/.test(text))
    return "back";
  if (/\b(side view|in profile|profile view|from the side|side-on)\b/.test(text)) return "side";
  if (/\b(close-up|closeup|headshot|head-and-shoulders|head and shoulders)\b/.test(text))
    return "face";
  if (/\b(full-body|full body|front view|from head to toe)\b/.test(text)) return "front";
}

/** The approved view closest to each sheet view; a back view has none. */
const closestViews: Partial<Record<SheetRole, CharacterView>> = {
  face: "portrait",
  side: "threeQuarter",
  front: "fullBody",
};

/**
 * The approved view closest to the shot a prompt describes: its sheet view's (sheetView), else a
 * three-quarter or waist-up shot's or a full-length one's.
 */
export function closestView(prompt: string): CharacterView | undefined {
  const role = sheetView(prompt);
  if (role) return closestViews[role];
  const text = prompt.toLowerCase();
  if (
    /\b(three-quarter|3\/4 view|waist-up|waist up|over (the|her|his|their) shoulder)\b/.test(text)
  )
    return "threeQuarter";
  if (/\b(full-length|full length|wide shot)\b/.test(text)) return "fullBody";
}

/**
 * The image of a character a prompt is drawn from: its approved view closest to the shot
 * (closestView), else the sheet's panel for the view the prompt names (sheetView), else the card's
 * first image.
 */
export function characterImage(
  card: Pick<Character, "referenceIds" | "sheet" | "views">,
  prompt: string,
): string | undefined {
  const closest = closestView(prompt);
  const approved = closest && card.views?.[closest];
  if (approved && card.referenceIds.includes(approved)) return approved;
  const view = sheetView(prompt);
  return (
    card.sheet?.panels?.find((panel) => panel.role === view)?.referenceId || card.referenceIds[0]
  );
}

/**
 * The images of a character Studio sends to a model, its first and its sheet's: any of them in a
 * run means the character.
 */
export const characterImageIds = (card: Pick<Character, "referenceIds" | "sheet">) => [
  ...card.referenceIds.slice(0, characterImages),
  ...(card.sheet?.panels || []).map((panel) => panel.referenceId),
];

/**
 * Whether a video profile animates subjects from its references rather than from a first frame,
 * such as MiniMax H3's Reference profiles: a character's sheet goes there whole.
 */
export const takesSubjects = (profile: {
  kind?: string;
  editReferences?: boolean;
  mediaInputs?: { id: string; role?: string }[];
}) =>
  profile.kind === "video" &&
  profile.editReferences === true &&
  Boolean(profile.mediaInputs?.length) &&
  !profile.mediaInputs!.some((slot) => slot.role === "start" || slot.role === "end");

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

/** A profile's Identity slot (shared/profiles.ts), such as PuLID's face input: where a character's image goes. */
export const identitySlot = (profile: { mediaInputs?: { id: string; role?: string }[] }) =>
  profile.mediaInputs?.find((input) => input.role === "identity")?.id;

/** Whether a character's image keeps its face on a profile: it edits with it or has an Identity slot. */
export const keepsIdentity = (
  profile: Parameters<typeof editsReferences>[0] & {
    mediaInputs?: { id: string; role?: string }[];
  },
) => Boolean(profile.mediaInputs?.length && (editsReferences(profile) || identitySlot(profile)));

/** Characters go to these first: a family that keeps them, or a profile with an Identity slot. */
export const keepsCharacterFaces = (profile: {
  keepsCharacters?: boolean;
  mediaInputs?: { id: string; role?: string }[];
}) => profile.keepsCharacters === true || Boolean(identitySlot(profile));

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
 * The profiles a character goes to, best first: those that keep a face, hair and build across new
 * outfits and scenes (a family with the catalogue's `keepsCharacters`, or an Identity slot such as
 * PuLID's), then any other that edits with references; `preferred` ids lead within each. Never an
 * img2img-only profile.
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
    return (keepsCharacterFaces(profile) ? 0 : 1000) + (at < 0 ? 999 : at);
  };
  return profiles.filter(keepsIdentity).sort((left, right) => rank(left) - rank(right));
}

/**
 * What leads a prompt for a character, with the card's description verbatim: the reference image
 * names the person and the description adds lasting looks, so the prompt after it only sets the
 * outfit and scene, naming its `images` in the plural when the run sends several, or by number
 * (1-based, in the run's order) where several characters share it. Without the image (`fromImage`
 * false) the description alone leads.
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

/** The prompt led by a card's identity (characterLead), unless it already holds it. */
export function withCharacter(prompt: string, description: string, fromImage = true) {
  const lead = characterLead(description, fromImage);
  if (!lead || prompt.includes(lead)) return prompt;
  const rest = prompt.trimStart();
  return rest ? `${lead} ${rest}` : lead;
}

const sentence = (text = "") => {
  const words = text.trim().replace(/[\s.,;:]+$/, "");
  return words && `${words[0].toUpperCase()}${words.slice(1)}.`;
};
/** Text continuing a sentence: a leading article or pronoun (A, The, Her) lower-cased, names kept. */
const midSentence = (text: string) =>
  text.replace(/^(A|An|The|Her|His|Their|Its|Some)\b/, (word) => word.toLowerCase());
/** What the person wears, as written; an outfit names its footwear, or the reference's carries over. */
export const outfitPart = (outfit = "") =>
  outfit.trim() ? `The person wears ${midSentence(outfit.trim().replace(/[\s.,;:]+$/, ""))}.` : "";
/** The place, which with a character's image replaces that image's own background. */
export function scenePart(scene = "", withImage = false) {
  const place = sentence(scene);
  return place && withImage
    ? `${place.slice(0, -1)}, in place of the reference image's background.`
    : place;
}
/**
 * The slots an outfit card's and a scene card's images go to beside a character's (MCP generate's
 * shots, behind `STUDIO_CARD_IMAGES` until proven on live), given the slots already `taken`: an
 * outfit an Outfit or Style slot, a scene a Pose/Layout slot. On an editing profile each can
 * instead use the next plain slot, outfit first. Never an Identity, start or end slot, nor a plain slot on
 * an img2img profile, where the image would be what the result is drawn from. A card left without
 * a slot stays words only (cardImageNote).
 */
export function cardImageSlots(
  profile: Parameters<typeof editsReferences>[0] & {
    mediaInputs?: { id: string; role?: string }[];
  },
  taken: string[],
  wanted: { outfit?: boolean; scene?: boolean },
) {
  const free = (profile.mediaInputs || []).filter((slot) => !taken.includes(slot.id));
  const plain = editsReferences(profile)
    ? free.filter((slot) => !slot.role || slot.role === "reference")
    : [];
  const roleSlot = (role: string) => free.find((slot) => slot.role === role)?.id;
  const outfit = wanted.outfit
    ? roleSlot("outfit") || roleSlot("style") || plain.shift()?.id
    : undefined;
  const scene = wanted.scene ? roleSlot("layout") || plain.shift()?.id : undefined;
  return {
    ...(outfit ? { outfit } : {}),
    ...(scene ? { scene } : {}),
  };
}

/** What a reply says of a card whose image found no slot (cardImageSlots). */
export const cardImageNote = (kind: "Outfit" | "Scene", references: number) =>
  `${kind} described in words; this model takes ${references} reference${references === 1 ? "" : "s"}.`;

/**
 * A shot composed from its parts, in the order and wording that held a character across ten outfits
 * and scenes on live (10 Nov): the character's lead (characterLead, with its image unless
 * `fromImage` is false), what the person wears (outfitPart), the scene (scenePart) and its fixed
 * layout, then the action and the camera.
 */
export function composePrompt({
  character,
  outfit,
  scene,
  layout,
  action,
  camera,
  fromImage = true,
}: {
  character?: string;
  outfit?: string;
  scene?: string;
  layout?: string;
  action?: string;
  camera?: string;
  fromImage?: boolean;
}) {
  return [
    character === undefined ? "" : characterLead(character, fromImage),
    outfitPart(outfit),
    scenePart(scene, character !== undefined && fromImage),
    sentence(layout),
    sentence(action),
    sentence(camera),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The prompt with `part` (an outfit's or scene's sentence) placed after the last of `after` it holds
 * (the parts that come first: a character's lead, an outfit), else at the start; unchanged when it
 * already holds it.
 */
export function withPart(prompt: string, part: string, after: string[] = []) {
  if (!part || prompt.includes(part)) return prompt;
  const at = Math.max(
    0,
    ...after.filter(Boolean).map((text) => {
      const found = prompt.indexOf(text);
      return found < 0 ? 0 : found + text.length;
    }),
  );
  const before = prompt.slice(0, at).trimEnd();
  const rest = prompt.slice(at).trimStart();
  return [before, part, rest].filter(Boolean).join(" ");
}

/** The prompt without `part` and the space that joined it. */
export function withoutPart(prompt: string, part: string) {
  const at = part ? prompt.indexOf(part) : -1;
  if (at < 0) return prompt;
  const before = prompt.slice(0, at).trimEnd();
  const after = prompt.slice(at + part.length).trimStart();
  return before && after ? `${before} ${after}` : before || after;
}
