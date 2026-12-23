import { useNavigate } from "@solidjs/router";
import { Clapperboard, Download, ImagePlus, RefreshCw, type IconNode } from "lucide";
import { createEffect } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { hasPlugin, useMe } from "../../queries/settings";
import { toast } from "../../ui/toast";
import { addItemReference, animate, recreate, referenceFailed } from "../composer/draft";
import { useRecreateWithAI } from "../composer/write-recreation";
import { setBrowsing } from "./open";

export type Use = "import" | "animate" | "recreate" | "reference";
export const USES: { use: Use; label: string; icon: IconNode }[] = [
  { use: "import", label: "Import", icon: Download },
  { use: "animate", label: "Animate", icon: Clapperboard },
  { use: "recreate", label: "Recreate", icon: RefreshCw },
  { use: "reference", label: "Reference in Composer", icon: ImagePlus },
];

/**
 * Carries an imported item into the composer; a plain import stays where it is. Recreating one that
 * came without a prompt has Studio write one from the picture, the browser staying open meanwhile;
 * where it can't, the notice offers the picture as a reference instead.
 */
export function useImported() {
  const navigate = useNavigate();
  const me = useMe();
  const ai = useRecreateWithAI();
  const writes = () =>
    hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant && ai.available();
  // Read ahead, so a press finds the answer loaded.
  createEffect(writes, () => {});
  const carry = (item: StoreMedia, use: Use) => {
    if (use === "animate") animate(item);
    else if (use === "recreate") recreate(item);
    else void addItemReference(item).catch(referenceFailed);
    setBrowsing(undefined);
    navigate("/create");
  };
  return (item: StoreMedia, use: Use) => {
    if (use === "import") return;
    if (use !== "recreate" || item.prompt.trim()) return carry(item, use);
    const instead = { label: "Reference", onClick: () => carry(item, "reference") };
    if (item.kind === "image" && writes()) ai.run(item, false, instead);
    else toast("No prompt to recreate it from", { action: instead });
  };
}
