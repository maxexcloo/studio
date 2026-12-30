// Continue in Iterate: a new session from a picture, in every item's menu beside Chat About This.
import { useNavigate } from "@solidjs/router";
import { IterationCw } from "lucide";

import { setBrowsing } from "../../../app/browse/browsing";
import { newTrailPath } from "../../../app/openers/trails";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";

/** Its row for a picture. `take` gives the picture's ID, importing it first where it must. */
export function useIterateRow() {
  const navigate = useNavigate();
  return (
    take: () => number | Promise<number | undefined>,
  ): MenuItem & { onSelect: () => void } => ({
    label: "Continue in Iterate",
    icon: <Icon of={IterationCw} />,
    onSelect: () =>
      void (async () => {
        const id = await take();
        if (!id) return;
        setBrowsing(undefined);
        navigate(newTrailPath(id));
      })(),
  });
}
