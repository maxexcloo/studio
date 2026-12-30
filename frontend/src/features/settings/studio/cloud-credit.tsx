import { For, Show } from "solid-js";

import { sortedBy } from "../../../lib/lists/sort";
import { dayLabel } from "../../../lib/values/format";
import { useTextCredits } from "../../../queries/admin";
import { Button } from "../../../ui/buttons/button";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";

/** Each cloud provider's remaining credit, or a link to its dashboard where it isn't reported. */
export function CloudCredit() {
  const credits = useTextCredits();
  const accounts = () =>
    sortedBy(
      [
        ...(credits.data?.providers ?? []).map((p) => ({
          label: p.label,
          reason: p.reason,
          amounts: p.amounts,
          used: p.used,
          resetsAt: p.resetsAt,
          reported: true,
          url: p.dashboardUrl,
        })),
        ...(credits.data?.dashboards ?? []).map((d) => ({
          label: d.label,
          reason: undefined,
          amounts: undefined,
          used: undefined,
          resetsAt: undefined,
          reported: false,
          url: d.url,
        })),
      ],
      (p) => p.label,
    );
  return (
    <>
      <Show when={accounts().length}>
        <Group title="Cloud Credit">
          {/* Providers that report credit and those that only link their dashboard, A–Z together. */}
          <For each={accounts()} keyed={(p) => p.label}>
            {(p) => (
              <Row
                stack
                label={p().label}
                hint={
                  p().reported
                    ? (p().reason ??
                      ([
                        // Weekly quota is nearly used, so Studio routes background cloud work locally.
                        credits.data?.held && p().used !== undefined && "Running Locally",
                        p().resetsAt && `Resets ${dayLabel(Date.parse(p().resetsAt!))}`,
                      ]
                        .filter(Boolean)
                        .join(" · ") ||
                        undefined))
                    : "Billing & usage dashboard."
                }
              >
                <Show when={p().reported}>
                  <span class="text-sm tabular-nums">
                    {p().used === undefined
                      ? p()
                          .amounts?.map(
                            (a) =>
                              `${a.available.toLocaleString("en-AU", { style: "currency", currency: a.currency })} left`,
                          )
                          .join(", ")
                      : `${Math.max(0, 100 - Math.round(p().used!))}% of weekly quota left`}
                  </span>
                </Show>
                <Show when={p().url}>
                  {(url) => (
                    <Button
                      as="a"
                      size="sm"
                      variant="secondary"
                      href={url()}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open
                    </Button>
                  )}
                </Show>
              </Row>
            )}
          </For>
        </Group>
      </Show>
    </>
  );
}
