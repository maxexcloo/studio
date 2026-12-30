import { Clapperboard, Download, Pencil, RefreshCw, type IconNode } from "lucide";
import { createEffect } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useOpenComposer } from "../../app/viewer/over";
import { toast } from "../../ui/notices/toast";
import {
  addItemReference,
  animate,
  editPicture,
  recreate,
  referenceFailed,
} from "../composer/draft/draft";
import { useRecreateWithAI } from "../composer/prompt/write-recreation";

export type Use = "import" | "animate" | "edit" | "recreate" | "reference";
export const USES: { use: Use; label: string; icon: IconNode }[] = [
  { use: "import", label: "Import", icon: Download },
  { use: "animate", label: "Animate", icon: Clapperboard },
  { use: "edit", label: "Edit", icon: Pencil },
  { use: "recreate", label: "Recreate", icon: RefreshCw },
];

/**
 * Carries an imported item into the composer; a plain import stays where it is. Recreating one that
 * came without a prompt has Studio write one from the picture, the browser staying open meanwhile;
 * where it can't, the notice offers the picture as a reference instead.
 */
export function useImported() {
  const openComposer = useOpenComposer();
  const ai = useRecreateWithAI();
  // Read ahead, so a press finds the answer loaded.
  createEffect(
    () => [ai.available("image"), ai.available("video")],
    () => {},
  );
  const carry = (item: StoreMedia, use: Use) => {
    if (use === "animate") animate(item);
    else if (use === "edit") void editPicture(item).catch(referenceFailed);
    else if (use === "recreate") recreate(item);
    else void addItemReference(item).catch(referenceFailed);
    openComposer();
  };
  return (item: StoreMedia, use: Use) => {
    if (use === "import") return;
    if (use !== "recreate" || item.prompt.trim()) return carry(item, use);
    const instead = { label: "Reference", onClick: () => carry(item, "reference") };
    if (item.kind === "video" && (ai.available("image") || ai.available("video")))
      ai.run(item, false, instead, ai.available("image") ? "image" : "video");
    else if (item.kind === "image" && ai.available("image")) ai.run(item, false, instead, "image");
    else toast("No prompt to recreate it from.", { action: instead });
  };
}
