import { useNavigate } from "@solidjs/router";
import { Clapperboard, Download, ImagePlus, RefreshCw, type IconNode } from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { toast } from "../../ui/toast";
import { addItemReference, animate, recreate, referenceFailed } from "../composer/draft";
import { setBrowsing } from "./open";

export type Use = "import" | "animate" | "recreate" | "reference";
export const USES: { use: Use; label: string; icon: IconNode }[] = [
  { use: "import", label: "Import", icon: Download },
  { use: "animate", label: "Animate", icon: Clapperboard },
  { use: "recreate", label: "Recreate", icon: RefreshCw },
  { use: "reference", label: "Reference in Composer", icon: ImagePlus },
];

/** What happens after an import: stay and say so, or carry the item into the composer. */
export function useImported() {
  const navigate = useNavigate();
  return (item: StoreMedia, use: Use) => {
    if (use === "import") return toast.success("Imported to Images");
    if (use === "animate") animate(item);
    else if (use === "recreate") recreate(item);
    else void addItemReference(item).catch(referenceFailed);
    setBrowsing(undefined);
    navigate("/create");
  };
}
