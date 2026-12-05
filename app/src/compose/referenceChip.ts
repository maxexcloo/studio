// The References chip: upload, saved references and recent gallery images, then the chosen ones
// by the part each plays. A video model that takes both offers frames or reference images first.
import type { StoreMedia } from "studio-web/types";

import { titleOf } from "@/data/media";
import type { Profile } from "@/data/models";
import {
  addReference,
  type Compose,
  leadReference,
  removeReference,
  setVideoMode,
} from "@/state/compose";
import { referenceRole, referenceSlots, ROLE_LABELS, takesBoth } from "@/state/references";
import { notify } from "@/ui/feedback";
import type { Action } from "@/ui/types";

import { uploadReference } from "./upload";

/** "References", "2 References", "Frames", "Start Frame" or "Start & End Frames", for the chip. */
export function referenceLabel(state: Compose, profile: Profile) {
  const count = state.settings.referenceIds?.length ?? 0;
  if (profile.kind === "image" || (takesBoth(profile) && state.videoMode === "references"))
    return count ? `${count} Reference${count === 1 ? "" : "s"}` : "References";
  if (count === 2) return "Start & End Frames";
  return count === 0 && takesBoth(profile) ? "Frames" : "Start Frame";
}

/** Frames or reference images, for a video model that reads either. */
function modeActions(state: Compose, profile: Profile): Action[] {
  if (!takesBoth(profile)) return [];
  const mode = (videoMode: Compose["videoMode"], title: string): Action => ({
    key: `mode-${videoMode}`,
    onPress: () => setVideoMode(videoMode, profile),
    section: "Use",
    selected: state.videoMode === videoMode,
    title,
  });
  return [
    mode("frames", "Start & End Frames"),
    mode("references", `Up to ${profile.videoReferences} References`),
  ];
}

export function referenceActions(
  state: Compose,
  profile: Profile,
  references: StoreMedia[],
  gallery: StoreMedia[],
): Action[] {
  const chosen = state.settings.referenceIds ?? [];
  const slots = referenceSlots(state.videoMode, profile);
  const known = new Map([...gallery, ...references].map((item) => [item.id, item]));
  const name = (id: number) => (known.get(id) ? titleOf(known.get(id)!) : "Reference");
  const next = ROLE_LABELS[referenceRole(state.videoMode, profile, chosen.length)];
  const pick =
    (detail: string) =>
    (item: StoreMedia): Action => ({
      detail,
      icon: "image",
      key: `${detail}-${item.id}`,
      onPress: () => addReference(item.id, slots),
      section: `Add ${next}`,
      title: titleOf(item),
    });
  const offered = (list: StoreMedia[]) =>
    list.filter((item) => item.kind === "image" && !chosen.includes(item.id)).slice(0, 6);
  return [
    ...modeActions(state, profile),
    ...(chosen.length >= slots
      ? []
      : [
          {
            icon: "upload" as const,
            key: "upload",
            onPress: () =>
              void uploadReference(slots).catch((error: Error) =>
                notify(`Could not upload the image: ${error.message}`, "warning"),
              ),
            section: `Add ${next}`,
            title: "Upload Image",
          },
          ...offered(references).map(pick("Reference")),
          ...offered(gallery).map(pick("Gallery")),
        ]),
    ...chosen.slice(1).map((id): Action => ({
      icon: "reference",
      key: `lead-${id}`,
      onPress: () => leadReference(id),
      section: "Chosen",
      title: `Use ${name(id)} First`,
    })),
    ...chosen.map((id, index): Action => ({
      destructive: true,
      detail: ROLE_LABELS[referenceRole(state.videoMode, profile, index)],
      key: `remove-${id}`,
      onPress: () => removeReference(id),
      title: `Remove ${name(id)}`,
    })),
  ];
}
