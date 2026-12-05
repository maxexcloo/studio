// Gallery's named toolbar actions: Show All leaves a Similar search, and the Comparisons view,
// which shows their media, opens the comparison list while the Compare plugin is on.
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { queries } from "studio-web";

import { changeGallery, type GalleryState } from "@/state/gallery";
import type { Action } from "@/ui/types";

export function useGalleryActions(state: GalleryState): Action[] {
  const compare = useQuery(queries.me()).data?.enabledPlugins?.includes("compare");
  if (state.similar)
    return [
      {
        icon: "close",
        key: "close-similar",
        onPress: () => changeGallery({ similar: undefined }),
        title: "Show All",
      },
    ];
  if (state.view === "comparisons" && compare)
    return [
      {
        icon: "compare",
        key: "comparison-list",
        onPress: () => router.push("/compare"),
        title: "All Comparisons",
      },
    ];
  return [];
}
