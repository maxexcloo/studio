// Like and Dislike over Studio's media. They teach taste; a dislike hides the item from the
// gallery with a brief Undo, and the Disliked filter shows it again.
import { useVerdict } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { showUndo } from "../../ui/notify";

export type Rating = "dislike" | "like";

/** Rates one item; rating it as it already is clears the rating. */
export function useRate() {
  const verdict = useVerdict();
  return (item: StoreMedia, rating: Rating) => {
    if (verdict.isPending && verdict.variables?.id === item.id) return;
    const next = item.verdict === rating ? "neutral" : rating;
    verdict.mutate(
      { id: item.id, verdict: next },
      {
        // Undo asks Studio to put back the verdict this replaced.
        onSuccess: () =>
          next === "dislike" &&
          showUndo("Disliked", () => verdict.mutate({ id: item.id, verdict: null })),
      },
    );
  };
}
