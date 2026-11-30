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
  const providers = [
    ...(data?.providers ?? []).map(({ label, amounts, reason }) => ({
      key: `balance:${label}`,
      label,
      description: reason,
      value: amounts
        ?.map(({ currency, available }) =>
          new Intl.NumberFormat("en-AU", {
            style: "currency",
            currency,
            currencyDisplay: "code",
          }).format(available),
        )
        .join(" · "),
    })),
    ...usage.map(({ label, used, resetsAt, reason }) => ({
      key: `quota:${label}`,
      label,
      description: used === undefined ? reason : resetsAt && `Resets ${formatDateTime(resetsAt)}.`,
      value:
        used === undefined
          ? undefined
          : `${Math.max(0, Math.round(100 - used))}% of Weekly Credits Left`,
    })),
  ].sort((left, right) => left.label.localeCompare(right.label));
  if (!providers.length && !error) return null;
  return (
    <SettingGroup title="Cloud">
      {error && <Alert color="red">{error.message}</Alert>}
      {providers.map(({ key, label, description, value }) => (
        <SettingRow key={key} label={label} description={description}>
          <Text size="sm" c={value === undefined ? "dimmed" : undefined}>
            {value ?? "Unavailable"}
          </Text>
        </SettingRow>
      ))}
    </SettingGroup>
  );
}
