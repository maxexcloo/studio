import { Suspense, useState } from "react";
import { useRestore } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { lazyLoaded } from "../../ui/lazyLoaded";

// The dialogs load when one first opens, keeping them out of the gallery's first load.
const [ItemDialogView, preloadItemDialog] = lazyLoaded(() =>
  import("./ItemDialogs").then((module) => module.ItemDialogView),
);

/** A dialog asking for one piece of text, such as Custom Motion, or a name (Save as Preset). */
export type TextRequest = {
  title: string;
  action: string;
  label: string;
  placeholder?: string;
  value?: string;
  send: (text: string) => void;
};

export type ItemDialog =
  | { kind: "text" | "name"; request: TextRequest }
  | { kind: "dislike"; send: (issue: string) => void }
  | { kind: "delete" | "notes" | "person" };

/**
 * The dialogs an item's actions open, kept by the surface that shows its actions so they outlive
 * a closing menu: `open` shows one and `dialogs` renders it.
 */
export function useItemDialogs(item: StoreMedia | undefined, onDeleted?: () => void) {
  const [shown, setShown] = useState<{ id: number; dialog: ItemDialog } | null>(null);
  const restore = useRestore();
  const close = () => setShown(null);
  const dialog = item && shown?.id === item.id ? shown.dialog : null;
  const dialogs = item && dialog && (
    <Suspense fallback={null}>
      <ItemDialogView item={item} dialog={dialog} close={close} onDeleted={onDeleted} />
    </Suspense>
  );
  return {
    open: (next: ItemDialog) => {
      void preloadItemDialog();
      if (item) setShown({ id: item.id, dialog: next });
    },
    restore: () => item && restore.mutate(item.id),
    opened: Boolean(dialog),
    dialogs,
  };
}

export type ItemDialogs = ReturnType<typeof useItemDialogs>;
