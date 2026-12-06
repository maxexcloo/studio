import { pictureItem, useMediaPreview } from "../../gallery/MediaPreview";
import type { Reference } from "./draft";
import { roleLabels } from "./slots";

export const mediaThumb = (id: number) => `/api/media/${id}/thumb`;
export const mediaFile = (id: number) => `/api/media/${id}/file`;
/** An image's display-sized copy, for screens; downloads, shares and edits use the file. */
export const mediaDisplay = (id: number) => `/api/media/${id}/file?size=display`;

/** "Reference 2" or "Start Frame", by the reference's role and place among that role's. */
export function referenceName(reference: Reference, references: Reference[]) {
  const peers = references.filter((each) => each.role === reference.role);
  const label = roleLabels[reference.role];
  return peers.length > 1 ? `${label} ${peers.indexOf(reference) + 1}` : label;
}

/** The references' pictures in the media preview, opening at one of them. */
export function useReferencePreview() {
  const preview = useMediaPreview();
  return {
    ...preview,
    show: (references: Reference[], at?: Reference) =>
      preview.open(
        references.map((reference) =>
          pictureItem({
            id: `${reference.role}:${reference.id}`,
            name: referenceName(reference, references),
            thumbnailUrl: mediaThumb(reference.id),
            url: mediaFile(reference.id),
          }),
        ),
        at ? references.indexOf(at) : 0,
      ),
  };
}
