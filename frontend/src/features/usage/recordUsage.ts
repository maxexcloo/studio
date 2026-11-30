import type { QueryClient } from "@tanstack/react-query";

import type { UsageEvent } from "../../../../shared/usage-statistics";
import { preferencesQuery } from "../settings/accountPreferences";

export const collectsUsageStatistics = (client: QueryClient) =>
  client.getQueryData(preferencesQuery.queryKey)?.collectUsageStatistics === true;

export function recordUsage(client: QueryClient, event: UsageEvent) {
  if (!collectsUsageStatistics(client)) return;
  void fetch("/api/usage-statistics", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Studio": "1" },
    keepalive: true,
    body: JSON.stringify(event),
  }).catch(() => {});
}
