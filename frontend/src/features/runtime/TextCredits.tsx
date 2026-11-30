import { Alert, Text } from "@mantine/core";
import { queryOptions, useQuery } from "@tanstack/react-query";

import type { TextCredits as ProviderCredits } from "../../../../shared/services";
import { api } from "../../api";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";

export const textCreditsQuery = queryOptions({
  queryKey: ["text-credits"],
  queryFn: () => api<{ providers: ProviderCredits[] }>("/api/providers/text-credits"),
  staleTime: 60_000,
  gcTime: 0,
});

export function TextCredits() {
  const { data, error } = useQuery(textCreditsQuery);
  if (error) return <Alert color="red">{error.message}</Alert>;
  if (!data?.providers.length) return null;
  return (
    <SettingGroup title="Cloud LLM Credits">
      {data.providers.map(({ label, amounts, reason }) => (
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
    </SettingGroup>
  );
}
