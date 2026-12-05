// How a model takes references. An image model takes edit pictures. A video model whose card
// counts reference images takes either a start and an end frame or up to that many references,
// never both; any other video model takes a start frame at most (internal/queue/references.go).
import type { Profile } from "@/data/models";

export type VideoMode = "frames" | "references";
export type ReferenceRole = "end" | "reference" | "start";

/** Whether the model offers a choice between frames and reference images. */
export const takesBoth = (profile: Profile) =>
  profile.kind === "video" && profile.videoReferences > 0;

/** How many references a request carries now. */
export function referenceSlots(mode: VideoMode, profile: Profile) {
  if (!takesBoth(profile)) return profile.references;
  return mode === "references" ? profile.videoReferences : 2;
}

/** The role the reference at this position plays. */
export function referenceRole(mode: VideoMode, profile: Profile, index: number): ReferenceRole {
  if (profile.kind === "image" || (takesBoth(profile) && mode === "references")) return "reference";
  return index === 0 ? "start" : "end";
}

export const ROLE_LABELS: Record<ReferenceRole, string> = {
  end: "End Frame",
  reference: "Reference",
  start: "Start Frame",
};
