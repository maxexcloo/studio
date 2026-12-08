import type { Profile } from "studio-web";

// How a model takes references (internal/queue/references.go): an image model edits pictures,
// a video model starts from a start frame, ends on an end frame or follows reference pictures,
// never frames and references together.
import type { Draft, Reference, ReferenceRole } from "./draft";

export type Slot = { role: ReferenceRole; label: string; max: number };

export const roleLabels: Record<ReferenceRole, string> = {
  end: "End Frame",
  reference: "Reference",
  start: "Start Frame",
};

/** Whether a video model offers the choice between frames and reference pictures. */
export const takesBoth = (profile: Profile | undefined) =>
  Boolean(profile?.kind === "video" && profile.frames.start && profile.videoReferences > 0);

/** The slots the model offers in the draft's video mode. */
export function referenceSlots(
  profile: Profile | undefined,
  videoMode: Draft["videoMode"],
): Slot[] {
  if (!profile) return [];
  const slot = (role: ReferenceRole, max: number) =>
    max > 0 ? [{ label: roleLabels[role], max, role }] : [];
  if (profile.kind === "image") return slot("reference", profile.references);
  const references = slot("reference", profile.videoReferences);
  const frames = [
    ...slot("start", Number(profile.frames.start)),
    ...slot("end", Number(profile.frames.end)),
  ];
  if (!frames.length) return references;
  return takesBoth(profile) && videoMode === "references" ? references : frames;
}

export const slotCapacity = (slots: Slot[]) => slots.reduce((sum, slot) => sum + slot.max, 0);

/** The references the model uses, in slot order, and those it can't place. */
export function placeReferences(references: Reference[], slots: Slot[]) {
  const placed: Reference[] = [];
  const unused: Reference[] = [];
  for (const reference of references) {
    const slot = slots.find((each) => each.role === reference.role);
    const taken = placed.filter((each) => each.role === reference.role).length;
    (slot && taken < slot.max ? placed : unused).push(reference);
  }
  const order = (reference: Reference) => slots.findIndex((slot) => slot.role === reference.role);
  return { placed: placed.sort((a, b) => order(a) - order(b)), unused };
}

/** The role a new reference fills: the chosen slot, else the first with room. */
export function nextRole(references: Reference[], slots: Slot[], chosen?: ReferenceRole) {
  const room = (slot: Slot) =>
    references.filter((reference) => reference.role === slot.role).length < slot.max;
  if (chosen && slots.some((slot) => slot.role === chosen)) return chosen;
  return slots.find(room)?.role;
}

/**
 * Adds a picture where the model has room: a single-picture slot takes the new one in place of
 * the old, a stack fills its next free place; a picture already in that role is left as it is.
 */
export function addReference(
  references: Reference[],
  id: number,
  slots: Slot[],
  chosen?: ReferenceRole,
): Reference[] | undefined {
  const role = nextRole(references, slots, chosen);
  const slot = slots.find((each) => each.role === role);
  if (!role || !slot) return undefined;
  if (references.some((reference) => reference.id === id && reference.role === role))
    return references;
  const same = references.filter((reference) => reference.role === role);
  if (same.length < slot.max) return [...references, { id, role }];
  if (slot.max !== 1) return undefined;
  return references.map((reference) => (reference.role === role ? { id, role } : reference));
}
