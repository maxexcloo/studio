import { useNavigate } from "@solidjs/router";
import { Clapperboard, Download, ImagePlus, RefreshCw, type IconNode } from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { addItemReference, animate, recreate, referenceFailed } from "../composer/draft";
import { setBrowsing } from "./open";

export type Use = "import" | "animate" | "recreate" | "reference";
export const USES: { use: Use; label: string; icon: IconNode }[] = [
  { use: "import", label: "Import", icon: Download },
  { use: "animate", label: "Animate", icon: Clapperboard },
  { use: "recreate", label: "Recreate", icon: RefreshCw },
  { use: "reference", label: "Reference in Composer", icon: ImagePlus },
];

/** Carries an imported item into the composer; a plain import stays where it is. */
export function useImported() {
  const navigate = useNavigate();
  return (item: StoreMedia, use: Use) => {
    if (use === "import") return;
    if (use === "animate") animate(item);
    else if (use === "recreate") recreate(item);
    else void addItemReference(item).catch(referenceFailed);
    setBrowsing(undefined);
    navigate("/create");
  };
}
