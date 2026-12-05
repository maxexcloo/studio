// What the bar asks attention for: Dream's unseen cards, and failed runs on Status. Dream and queue
// events keep both current.
import { useQuery } from "@tanstack/react-query";
import { dreamQueries, queries } from "studio-web";

import { useDreamOff } from "./dream";

export function useBadges() {
  const dream = !useDreamOff();
  const count = useQuery({ ...dreamQueries.count(), enabled: dream }).data;
  const failed = useQuery(queries.queue()).data?.failed ?? 0;
  const unseen = (count?.image.ready ?? 0) + (count?.video.ready ?? 0);
  return {
    dream: dream && unseen > 0 ? unseen : undefined,
    status: failed > 0 ? ("bad" as const) : undefined,
  };
}
