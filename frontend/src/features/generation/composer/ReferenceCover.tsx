import { ActionIcon, Image } from "@mantine/core";

import { useDraft } from "./draft";
import { mediaThumb, useReferencePreview } from "./referenceMedia";

/** The compact composer's first reference, which opens every reference picture in the preview. */
export function ReferenceCover() {
  const references = useDraft((draft) => draft.references);
  const preview = useReferencePreview();
  const [cover] = references;
  if (!cover) return null;
  return (
    <>
      <ActionIcon
        aria-label="Preview References"
        variant="transparent"
        size={44}
        onClick={() => preview.show(references)}
      >
        <Image src={mediaThumb(cover.id)} alt="" w={34} h={34} radius="md" />
      </ActionIcon>
      {preview.element}
    </>
  );
}
