import { useQuery } from "@tanstack/react-query";
import { settingsQueries } from "studio-web";
import type { StoreUsageRecord } from "studio-web/types";

import { plural } from "../../ui/plural";
import { useAccount } from "../auth/AccountGate";

export type ModelUse = { runs: number; failed: number; starred: number; marked: number };

const percent = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;

/** Each model's runs, failures and rated outputs over the account's last 30 days. */
function totalsByModel(rows: StoreUsageRecord[]) {
  const totals = new Map<string, ModelUse>();
  for (const row of rows) {
    const total = totals.get(row.model) ?? { runs: 0, failed: 0, starred: 0, marked: 0 };
    total.runs += row.completed + row.failed;
    total.failed += row.failed;
    total.starred += row.starred;
    total.marked += row.marked;
    totals.set(row.model, total);
  }
  return totals;
}

/** "12 Runs · 8% Failed · 75% Liked", leaving out what is zero or unrated. */
export const summary = (use?: ModelUse) =>
  use?.runs
    ? [
        plural(use.runs, "Run"),
        use.failed > 0 && `${percent(use.failed, use.runs)} Failed`,
        use.marked > 0 && `${percent(use.starred, use.marked)} Liked`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "No Runs";

/** The account's 30 days of use by model; job events keep it current. */
export function useModelUse() {
  const self = useAccount().data?.id ?? 0;
  const usage = useQuery({ ...settingsQueries.usage(self, 30), enabled: self > 0 });
  return totalsByModel(usage.data ?? []);
}
