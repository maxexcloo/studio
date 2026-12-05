import { useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { useAccess } from "../generation/composer/access";
import { maxImages } from "../library/PersonImages";
import { SavePersonDialog } from "../library/SavePersonDialog";
import { itemAction } from "./itemActions";
import type { GallerySelection } from "./useGallerySelection";

/**
 * The selection's Discover ▾ › Save Person…: when everything selected is a finished image, up to a
 * person's limit, they become one person, the first their cover. Saving ends the selection.
 */
export function useSelectionPerson(selection: GallerySelection, images: StoreMedia[]) {
  const { characters } = useAccess();
  const [saving, setSaving] = useState<number[] | null>(null);
  const fits =
    characters &&
    images.length > 0 &&
    images.length === selection.selected.size &&
    images.length <= maxImages;
  return {
    action:
      fits &&
      itemAction("discover", {
        menu: [
          [
            itemAction("savePerson", {
              label: "Save Person…",
              onClick: () => setSaving(images.map((image) => image.id)),
            }),
          ],
        ],
      }),
    dialog: saving && (
      <SavePersonDialog images={saving} onClose={() => setSaving(null)} onSaved={selection.end} />
    ),
  };
}
