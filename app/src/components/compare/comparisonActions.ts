// What a comparison's menu offers, in its list row and on its page: Compare Again, the rating,
// Rename and Archive or Restore.
import { router } from "expo-router";

import { type Comparison, type ComparisonRating, useCompareActions } from "@/data/compare";
import { notify, prompt, tap } from "@/ui/feedback";
import type { Action } from "@/ui/types";

export function useComparisonActions() {
  const { again, archive, edit } = useCompareActions();

  const rate = (comparison: Comparison, rating: Exclude<ComparisonRating, "neutral">) => {
    tap();
    edit.mutate({ id: comparison.id, rating: comparison.rating === rating ? "neutral" : rating });
  };
  const rename = async (comparison: Comparison) => {
    const title = await prompt({
      confirm: "Rename",
      title: "Rename Comparison",
      value: comparison.title,
    });
    if (title?.trim() && title !== comparison.title)
      edit.mutate({ id: comparison.id, title: title.trim() });
  };
  /** Runs it again as a new comparison, then opens that one. */
  const runAgain = (comparison: Comparison) =>
    again.mutate(comparison.id, {
      onSuccess: ({ id }) => {
        notify("Comparing again", "success");
        router.push({ params: { id: String(id) }, pathname: "/compare/[id]" });
      },
    });

  const ratingAction = (comparison: Comparison, rating: "dislike" | "like"): Action => {
    const chosen = comparison.rating === rating;
    return {
      icon: rating === "like" ? (chosen ? "liked" : "like") : chosen ? "disliked" : "dislike",
      key: rating,
      onPress: () => rate(comparison, rating),
      selected: chosen,
      title: rating === "like" ? "Like" : "Dislike",
    };
  };

  /** The comparison's actions; the list adds Open first. */
  return (comparison: Comparison): Action[] => {
    const archived = comparison.archivedAt !== undefined;
    return [
      ...(archived
        ? []
        : [
            {
              disabled: again.isPending,
              icon: "retry" as const,
              key: "again",
              onPress: () => runAgain(comparison),
              title: "Compare Again",
            },
            ratingAction(comparison, "like"),
            ratingAction(comparison, "dislike"),
            {
              icon: "edit" as const,
              key: "rename",
              onPress: () => void rename(comparison),
              title: "Rename",
            },
          ]),
      archived
        ? {
            icon: "undo",
            key: "restore",
            onPress: () => archive.mutate({ archived: true, id: comparison.id }),
            title: "Restore",
          }
        : {
            destructive: true,
            icon: "trash",
            key: "archive",
            onPress: () => archive.mutate({ archived: false, id: comparison.id }),
            title: "Archive",
          },
    ];
  };
}
