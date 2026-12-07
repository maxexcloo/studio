import { Button, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { cloudQueries } from "studio-web/cloud";
import type { CloudCreditAmount } from "studio-web/types";

import { compareNames } from "../../ui/compareNames";
import { PreviewList } from "../../ui/PreviewList";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";

const formatAmount = (currency: string, amount: number) =>
  new Intl.NumberFormat("en-AU", {
    style: "currency",
    currency,
    currencyDisplay: "code",
    maximumFractionDigits: 9,
  }).format(amount);

/** What a balance is made of, such as "USD 5.00 granted · USD 2.00 reserved". */
const details = ({ currency, ...amount }: CloudCreditAmount) =>
  (
    [
      ["balance", "balance"],
      ["granted", "granted"],
      ["toppedUp", "topped up"],
      ["reserved", "reserved"],
      ["keySpent", "spent by this key"],
      ["keyLimit", "key limit"],
    ] as const
  ).flatMap(([key, label]) =>
    amount[key] === undefined ? [] : [`${formatAmount(currency, amount[key])} ${label}`],
  );

/**
 * Settings › Workers › Cloud Credits: each text provider's balance, each Grok account's weekly
 * credits left and their dashboards. Balances change only as cloud work runs, so they load as
 * Workers opens and with Refresh.
 */
export function CloudCredits() {
  const credits = useQuery(cloudQueries.credits()).data;
  const rows = [
    ...(credits?.providers ?? []).map(
      ({ label, amounts, reason, dashboardUrl, used, resetsAt }) => ({
        label,
        dashboardUrl,
        description: [
          reason,
          ...(amounts ?? []).flatMap(details),
          resetsAt && `Resets ${new Date(resetsAt).toLocaleString()}`,
        ]
          .filter(Boolean)
          .join(" · "),
        value:
          used !== undefined
            ? `${Math.max(0, Math.round(100 - used))}% of Weekly Credits Left`
            : (amounts
                ?.map(({ currency, available }) => formatAmount(currency, available))
                .join(" · ") ?? "Unavailable"),
      }),
    ),
    ...(credits?.dashboards ?? []).map(({ label, url }) => ({
      label,
      dashboardUrl: url,
      description: undefined,
      value: undefined,
    })),
  ].sort((left, right) => compareNames(left.label, right.label));
  if (!rows.length) return null;
  return (
    <SettingGroup title="Cloud Credits">
      <PreviewList items={rows}>
        {(shown) => (
          <div>
            {shown.map(({ label, description, value, dashboardUrl }) => (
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
                    variant="default"
                    aria-label={`Open ${label} Dashboard`}
                  >
                    Open Dashboard
                  </Button>
                )}
              </SettingRow>
            ))}
          </div>
        )}
      </PreviewList>
    </SettingGroup>
  );
}
