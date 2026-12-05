// Usage Statistics: one account's runs by model over a chosen period, then the anonymous interface
// action counts an administrator can switch on and clear.
import { useState } from "react";

import { useAdminState } from "@/data/admin";
import { useMe } from "@/data/settings";
import { usageByModel, useUsageEvents, useUsageStatistics } from "@/data/studioAdmin";
import { durationLabel } from "@/data/units";
import { confirm } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import type { Field, FormSection } from "@/ui/types";

const PERIODS = [7, 30, 90].map((days) => ({ label: `${days} Days`, value: String(days) }));

/** "composer-submitted" → "Composer Submitted" */
const words = (text: string) =>
  text
    .split("-")
    .map((word) => (word[0]?.toUpperCase() ?? "") + word.slice(1))
    .join(" ");

function useRunsSection(): FormSection {
  const me = useMe().data;
  const accounts = useAdminState().data?.accounts ?? [];
  const [owner, setOwner] = useState<number>();
  const [days, setDays] = useState(30);
  const chosen = owner ?? me?.id;
  const usage = useUsageStatistics(chosen, days);
  const models = usageByModel(usage.data ?? []);
  const rows: Field[] = models.map((row) => ({
    description: `${words(row.kind.replace(".", "-"))} · ${row.completed} Done · ${row.failed} Failed`,
    id: `${row.kind}/${row.model}`,
    kind: "value",
    label: row.model,
    value: `${row.outputs} ${row.outputs === 1 ? "Output" : "Outputs"} · ${durationLabel(row.milliseconds)}`,
  }));
  return {
    fields: [
      {
        id: "account",
        kind: "choice",
        label: "Account",
        onChange: (id) => setOwner(Number(id)),
        options: accounts.map((account) => ({ label: account.name, value: String(account.id) })),
        style: "menu",
        value: String(chosen ?? ""),
      },
      {
        id: "period",
        kind: "choice",
        label: "Period",
        onChange: (value) => setDays(Number(value)),
        options: PERIODS,
        style: "segmented",
        value: String(days),
      },
      ...rows,
    ],
    footer: usage.isError
      ? "Usage could not load."
      : usage.isSuccess && rows.length === 0
        ? "No runs in this period."
        : "Outputs and run time by model; cloud runs take no GPU time.",
    id: "runs",
    title: "Runs",
  };
}

export default function UsageStatistics() {
  const runs = useRunsSection();
  const { clear, current, toggle } = useUsageEvents();
  const events = current.data;
  const clearAll = async () => {
    const options = {
      confirm: "Clear",
      message: "Every collected count is removed.",
      title: "Clear Usage Statistics",
    };
    if (await confirm(options)) clear.mutate();
  };
  const totals: Field[] = (events?.totals ?? []).map((total) => ({
    description: `${words(total.surface)} · ${words(total.outcome)}${total.wait === "none" ? "" : ` · ${total.wait.replaceAll("-", " ")}`}`,
    id: `${total.action}/${total.surface}/${total.outcome}/${total.wait}`,
    kind: "value",
    label: words(total.action),
    value: String(total.count),
  }));
  return (
    <FormView
      sections={[
        runs,
        {
          fields: [
            {
              description:
                "Counts suggestions and composer submissions without recording who acted.",
              disabled: !events || toggle.isPending,
              id: "collect",
              kind: "toggle",
              label: "Collect Interface Statistics",
              onChange: (on) => toggle.mutate(on),
              value: events?.enabled ?? false,
            },
            ...totals,
          ],
          footer: current.isError
            ? "Interface statistics could not load."
            : events && totals.length === 0
              ? "Nothing collected yet."
              : events && `The last ${events.days} days.`,
          id: "events",
          title: "Interface",
        },
        {
          danger: true,
          fields: [
            {
              action: {
                destructive: true,
                disabled: clear.isPending || totals.length === 0,
                key: "clear",
                onPress: () => void clearAll(),
                title: "Clear",
              },
              id: "clear",
              kind: "button",
              label: "Clear Interface Statistics",
            },
          ],
          id: "danger",
          title: "Danger Zone",
        },
      ]}
    />
  );
}
