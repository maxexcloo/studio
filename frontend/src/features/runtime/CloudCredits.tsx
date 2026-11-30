import { Alert, Text } from "@mantine/core";
import { queryOptions, useQuery } from "@tanstack/react-query";

import type { CloudUsage, TextCredits as ProviderCredits } from "../../../../shared/services";
import { api } from "../../api";
import { formatDateTime } from "../../ui/dates";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";

export const textCreditsQuery = queryOptions({
  queryKey: ["text-credits"],
  queryFn: () => api<{ providers: ProviderCredits[] }>("/api/providers/text-credits"),
  staleTime: 60_000,
  gcTime: 0,
});

export function CloudCredits({ usage = [] }: { usage?: CloudUsage[] }) {
  const { data, error } = useQuery(textCreditsQuery);
  if (!data?.providers.length && !usage.length && !error) return null;
  return (
    <SettingGroup title="Cloud Credits">
      {error && <Alert color="red">{error.message}</Alert>}
      {data?.providers.map(({ label, amounts, reason }) => (
        <SettingRow key={label} label={label} description={reason}>
          <Text size="sm" c={amounts ? undefined : "dimmed"}>
            {amounts
              ? amounts
                  .map(({ currency, available }) =>
                    new Intl.NumberFormat("en-AU", {
                      style: "currency",
                      currency,
                      currencyDisplay: "code",
                    }).format(available),
                  )
                  .join(" · ")
              : "Unavailable"}
          </Text>
        </SettingRow>
      ))}
      {usage.map(({ label, used, resetsAt, reason }) => (
        <SettingRow
          key={label}
          label={label}
          description={
            used === undefined
              ? reason
              : resetsAt
                ? `Resets ${formatDateTime(resetsAt)}.`
                : undefined
          }
        >
          <Text size="sm" c={used === undefined ? "dimmed" : undefined}>
            {used === undefined
              ? "Unavailable"
              : `${Math.max(0, Math.round(100 - used))}% of Weekly Credits Left`}
          </Text>
        </SettingRow>
      ))}
    </SettingGroup>
  );
}
