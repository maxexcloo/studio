import { Button, Text } from "@mantine/core";
import { queryOptions, useQuery } from "@tanstack/react-query";

import type { CloudUsage, TextCreditsStatus } from "../../../../shared/services";
import { api } from "../../api";
import { formatDateTime } from "../../ui/dates";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useFailureBanner } from "../../ui/useFailureBanner";

export const textCreditsQuery = queryOptions({
  queryKey: ["text-credits"],
  queryFn: () => api<TextCreditsStatus>("/api/providers/text-credits"),
  staleTime: 60_000,
  gcTime: 0,
});

const formatAmount = (currency: string, amount: number) =>
  new Intl.NumberFormat("en-AU", {
    style: "currency",
    currency,
    currencyDisplay: "code",
    maximumFractionDigits: 9,
  }).format(amount);

export function CloudCredits({ usage = [] }: { usage?: CloudUsage[] }) {
  const { data, error } = useQuery(textCreditsQuery);
  useFailureBanner(error);
  const providers = [
    ...(data?.providers ?? []).map(({ label, amounts, reason, dashboardUrl }) => ({
      label,
      dashboardUrl,
      description: [
        reason,
        ...(amounts ?? []).flatMap(({ currency, details }) =>
          Object.entries(details ?? {}).flatMap(([label, amount]) =>
            amount === undefined ? [] : [`${formatAmount(currency, amount)} ${label}`],
          ),
        ),
      ]
        .filter(Boolean)
        .join(" · "),
      value:
        amounts?.map(({ currency, available }) => formatAmount(currency, available)).join(" · ") ??
        "Unavailable",
    })),
    ...usage.map(({ label, used, resetsAt, reason, dashboardUrl }) => ({
      label,
      dashboardUrl,
      description: used === undefined ? reason : resetsAt && `Resets ${formatDateTime(resetsAt)}.`,
      value:
        used === undefined
          ? "Unavailable"
          : `${Math.max(0, 100 - used).toLocaleString("en-AU", { maximumFractionDigits: 2 })}% of Weekly Credits Left`,
    })),
    ...(data?.dashboards ?? []).map((dashboard) => ({
      ...dashboard,
      description: undefined,
      value: undefined,
    })),
  ].sort((left, right) => left.label.localeCompare(right.label));
  if (!providers.length) return null;
  return (
    <SettingGroup title="Cloud Credits">
      {providers.map(({ label, description, value, dashboardUrl }) => (
        <SettingRow key={label} label={label} description={description}>
          {value && (
            <Text size="sm" c={value === "Unavailable" ? "dimmed" : undefined}>
              {value}
            </Text>
          )}
          {dashboardUrl && (
            <Button
              component="a"
              href={dashboardUrl}
              target="_blank"
              rel="noreferrer"
              size="compact-sm"
              variant="subtle"
              aria-label={`Open ${label} Dashboard`}
            >
              Open Dashboard
            </Button>
          )}
        </SettingRow>
      ))}
    </SettingGroup>
  );
}
