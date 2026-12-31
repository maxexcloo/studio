import { cloudQueries } from "../../data/plugin-cache/cloud";
import { useCloud } from "./models";

/** Each cloud provider's remaining credit or quota, for administrators alone. */
export const useTextCredits = () => useCloud(cloudQueries.credits, null);

type Credit = NonNullable<
  NonNullable<ReturnType<typeof useTextCredits>["data"]>["providers"]
>[number];

/** The percent of a provider's weekly quota left, where it has one. */
export const quotaLeft = (p: Pick<Credit, "used">) =>
  p.used === undefined ? undefined : Math.max(0, 100 - Math.round(p.used));

/** The money left with a provider, in each currency it holds. */
export const moneyLeft = (p: Pick<Credit, "amounts">) =>
  (p.amounts ?? [])
    .map((a) => a.available.toLocaleString("en-AU", { style: "currency", currency: a.currency }))
    .join(", ");
