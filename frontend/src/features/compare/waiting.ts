import { useQuery } from "@tanstack/react-query";
import { dreamQueries } from "studio-web";

import { usePlugin } from "../auth/AccountGate";

/** How many Dream comparisons wait for a verdict; Dream's card events keep it current. */
export function useWaitingComparisons() {
  const dream = usePlugin("dream");
  return (
    useQuery({
      ...dreamQueries.count(),
      enabled: dream,
      select: (count) => count.image.comparisons + count.video.comparisons,
    }).data || 0
  );
}
