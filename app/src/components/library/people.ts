// A person: up to twelve gallery images of them, which the composer can use as references.
import { type KindForm, list } from "./fields";
import { imagesField } from "./media";

export const personForm: KindForm = {
  needs: ["images"],
  initial: { referenceIds: [] },
  keys: ["legacyReferenceIds", "referenceIds"],
  sections: (data, set, context) => {
    const missing = list(data.legacyReferenceIds).length;
    return [
      {
        fields: [
          imagesField(
            data,
            (patch) => set({ referenceIds: patch.referenceIds ?? [] }),
            context,
            "referenceIds",
            "Images",
            12,
          ),
          ...(missing
            ? [
                {
                  id: "missing",
                  kind: "note" as const,
                  text: `${missing} legacy ${missing === 1 ? "image was" : "images were"} not found in the gallery.`,
                },
              ]
            : []),
        ],
        footer: "Images of this person from your gallery, up to twelve.",
        id: "images",
        title: "Images",
      },
    ];
  },
};
