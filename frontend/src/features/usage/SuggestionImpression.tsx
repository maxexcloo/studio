import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { type SuggestionUsageSurface, usageWait } from "../../../../shared/usage-statistics";
import { collectsUsageStatistics, recordUsage } from "./recordUsage";

export function SuggestionImpression({
  surface,
  outcome,
}: {
  surface: SuggestionUsageSurface;
  outcome?: "ready" | "unavailable";
}) {
  const client = useQueryClient();
  const started = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (started.current === undefined)
      started.current = collectsUsageStatistics(client) ? performance.now() : null;
    if (!outcome || started.current === null) return;
    const wait = usageWait(performance.now() - started.current);
    started.current = null;
    recordUsage(client, { action: "suggestions-opened", surface, outcome, wait });
  }, [client, outcome, surface]);
  return null;
}
