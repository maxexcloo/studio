// How pictures reach the draft's references: uploaded files, gallery items (a video gives a
// frame) and references already saved, each placed in the next slot with room.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, queries } from "studio-web";

import { failure } from "../../../ui/notify";
import { type ReferenceRole, getDraft, setDraft } from "./draft";
import { useComposerProfile } from "./profile";
import { composerMutations } from "./settled";
import { addReference, referenceSlots } from "./slots";

/** A gallery tile dragged onto the composer carries `{ id, type }` under this type. */
export const galleryReferenceType = "application/x-studio-gallery-item";

/** A gallery item to place: an image as it is, a video as one frame (`frame` in ms, else its last). */
export type GalleryReference = { id: number | string; type?: string; frame?: number };

/** Places pasted, dropped, chosen or shared pictures in the draft's reference slots. */
export function useReferenceInput() {
  const client = useQueryClient();
  const { profile } = useComposerProfile();
  /** Places a saved reference picture; false when no slot has room. */
  function place(id: number, role?: ReferenceRole) {
    const draft = getDraft();
    const next = addReference(draft.references, id, referenceSlots(profile, draft.videoMode), role);
    if (!next) return false;
    if (next !== draft.references) setDraft({ ...draft, references: next });
    return true;
  }
  const upload = useMutation({
    mutationKey: composerMutations.upload,
    // Files go one at a time, each placed as it lands; a failure stops the rest.
    mutationFn: async ({ files, role }: { files: File[]; role?: ReferenceRole }) => {
      for (const file of files) {
        const form = new FormData();
        form.append("file", file, file.name || "reference.png");
        const [saved] =
          (await api.request("POST /api/reference-assets/upload", { body: form })) ?? [];
        if (!saved || !place(saved.id, role)) break;
      }
    },
  });
  const gallery = useMutation({
    mutationKey: composerMutations.galleryReference,
    mutationFn: async ({ item, role }: { item: GalleryReference; role?: ReferenceRole }) => {
      const mediaId = Number(item.id);
      let at: number | undefined;
      if (item.type === "video" || item.type === undefined) {
        const media = await client.fetchQuery(queries.item(mediaId));
        if (media.kind === "video")
          at = item.frame !== undefined ? item.frame / 1000 : Math.max(0, media.duration - 0.1);
      }
      const saved = await api
        .request("POST /api/reference-assets/from-gallery", {
          body: { mediaId, ...(at !== undefined && { at }) },
        })
        .catch(() => {
          throw new Error(
            "A Gallery reference could not be added. Add it again before generating.",
          );
        });
      if (!place(saved.id, role))
        throw new Error("The draft no longer has room for the Gallery reference.");
    },
  });
  return {
    adding: gallery.isPending,
    uploading: upload.isPending,
    place,
    uploadFiles: (files: File[], role?: ReferenceRole) => {
      const pictures = files.filter((file) => file.type.startsWith("image/"));
      if (pictures.length) upload.mutate({ files: pictures, role });
    },
    addGallery: (item: GalleryReference, role?: ReferenceRole, onPlaced?: () => void) =>
      gallery.mutate({ item, role }, { onSuccess: onPlaced }),
    /** Places a gallery item from its dragged data. */
    addGalleryItem: (data: string, role?: ReferenceRole) => {
      try {
        gallery.mutate({ item: JSON.parse(data) as GalleryReference, role });
      } catch (error) {
        failure(error);
      }
    },
  };
}
