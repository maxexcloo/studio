import { useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { icons } from "../../ui/icons";
import { useAccess } from "../generation/composer/access";
import { maxImages } from "../library/PersonImages";
import { SavePersonDialog } from "../library/SavePersonDialog";
import { itemAction } from "./itemActions";
import type { GallerySelection } from "./useGallerySelection";

/**
 * The selection's Edit: Reference in Composer, and Save Person… when everything selected is a
 * finished image, up to a person's limit; they become one person, the first their cover. Saving
 * ends the selection.
 */
export function useSelectionEdit(
  selection: GallerySelection,
  images: StoreMedia[],
  placeReferences: () => void,
  busy: boolean,
) {
  const { characters } = useAccess();
  const [saving, setSaving] = useState<number[] | null>(null);
  const fits =
    characters &&
    images.length > 0 &&
    images.length === selection.selected.size &&
    images.length <= maxImages;
  const reference = { label: "Reference in Composer", icon: icons.reference };
  return {
    action: fits
      ? itemAction("edit", {
          disabled: busy,
          menu: [
            [
              { id: "use-reference", ...reference, onClick: placeReferences },
              itemAction("savePerson", {
                label: "Save Person…",
                onClick: () => setSaving(images.map((image) => image.id)),
              }),
            ],
          ],
        })
      : itemAction("edit", { ...reference, disabled: busy, onClick: placeReferences }),
    dialog: saving && (
      <SavePersonDialog images={saving} onClose={() => setSaving(null)} onSaved={selection.end} />
    ),
  };
}
