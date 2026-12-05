import { SegmentedControl } from "@mantine/core";

import { type Draft, type Reference, setDraft, useDraft } from "./draft";
import { useComposerProfile } from "./profile";
import { addReference, referenceSlots, takesBoth } from "./slots";

/** A video model that reads frames or reference pictures takes one way at a time. */
export function VideoMode() {
  const { profile } = useComposerProfile();
  const references = useDraft((draft) => draft.references);
  const videoMode = useDraft((draft) => draft.videoMode);
  if (!takesBoth(profile)) return null;
  return (
    <SegmentedControl
      aria-label="Video References"
      fullWidth
      value={videoMode}
      onChange={(value) => {
        // The pictures carry over, in order, into the other way's slots while they have room.
        const next = value as Draft["videoMode"];
        const into = referenceSlots(profile, next);
        const moved = references.reduce<Reference[]>(
          (kept, reference) => addReference(kept, reference.id, into) ?? kept,
          [],
        );
        setDraft((draft) => ({ ...draft, references: moved, videoMode: next }));
      }}
      data={[
        { label: "Start & End Frames", value: "frames" },
        { label: `Up to ${profile?.videoReferences} References`, value: "references" },
      ]}
    />
  );
}
