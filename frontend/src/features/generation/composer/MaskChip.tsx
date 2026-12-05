import { Button } from "@mantine/core";
import { Suspense, memo, useState } from "react";

import { icons } from "../../../ui/icons";
import { lazyLoaded } from "../../../ui/lazyLoaded";
import { chipProps } from "../chip";
import { setDraft, useDraft } from "./draft";
import { useComposerProfile } from "./profile";
import { maskFor } from "./request";
import { placeReferences, referenceSlots } from "./slots";

const [MaskEditor, loadMaskEditor] = lazyLoaded(() =>
  import("./MaskEditor").then((module) => module.default),
);

/** Paint Mask, or Edit Mask once painted, while an inpainting model edits a first reference. */
export const MaskChip = memo(function MaskChip() {
  const { profile } = useComposerProfile();
  // Only what the mask depends on, so typing the prompt leaves the chip alone.
  const kind = useDraft((each) => each.kind);
  const references = useDraft((each) => each.references);
  const videoMode = useDraft((each) => each.videoMode);
  const saved = useDraft((each) => each.mask);
  const [opened, setOpened] = useState(false);
  const first = placeReferences(references, referenceSlots(profile, videoMode)).placed[0];
  if (kind !== "image" || !profile?.inpaint || !first) return null;
  const mask = maskFor({ mask: saved, references, videoMode }, profile);
  return (
    <>
      <Button
        {...chipProps}
        leftSection={<icons.mask size={14} />}
        onPointerEnter={loadMaskEditor}
        onFocus={loadMaskEditor}
        onClick={() => setOpened(true)}
      >
        {mask ? "Edit Mask" : "Paint Mask"}
      </Button>
      {opened && (
        <Suspense>
          <MaskEditor
            id={first.id}
            mask={mask}
            close={() => setOpened(false)}
            save={(data) =>
              setDraft((each) => ({ ...each, mask: data ? { data, id: first.id } : undefined }))
            }
          />
        </Suspense>
      )}
    </>
  );
});
