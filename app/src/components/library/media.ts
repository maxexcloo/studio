// Gallery images on a record, such as a person's references or a preset's: thumbnails with Remove,
// and the newest gallery images to add.
import type { Field } from "@/ui/types";

import { type Data, type FormContext, list, type Setter } from "./fields";

export function imagesField(
  data: Data,
  set: Setter,
  context: FormContext,
  key: string,
  label: string,
  slots: number,
): Field {
  const ids = list(data[key]).filter((id): id is number => typeof id === "number");
  return {
    actions: context.images
      .filter((image) => !ids.includes(image.id))
      .slice(0, 20)
      .map((image) => ({
        icon: "image" as const,
        key: String(image.id),
        onPress: () => set({ [key]: [...ids, image.id].slice(0, slots) }),
        title: image.title,
      })),
    id: key,
    items: ids.map((id) => ({
      id: String(id),
      thumb: `/api/media/${id}/thumb`,
      title: `Image ${id}`,
    })),
    kind: "media",
    label,
    onRemove: (id) => {
      const next = ids.filter((each) => String(each) !== id);
      set({ [key]: next.length ? next : undefined });
    },
    slots,
  };
}
