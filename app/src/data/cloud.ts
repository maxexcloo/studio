// Cloud generation: today's usage against the daily limit, which the quota event keeps current,
// the local models it falls back to, and for administrators the text providers' credits and a way to raise one account's limit today.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, useStudioEvent } from "studio-web";
import type { CloudCreditAmount } from "studio-web/types";

const keys = {
  credits: ["plugin", "cloud", "credits"],
  fallbacks: ["plugin", "cloud", "fallbacks"],
  usage: ["plugin", "cloud", "usage"],
} as const;

export function useCloudUsage() {
  const client = useQueryClient();
  const usage = useQuery({
    queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/usage", { signal }),
    queryKey: keys.usage,
  });
  useStudioEvent("cloud.quota", (status) => client.setQueryData(keys.usage, status));
  return usage;
}

/** The local model each cloud kind runs on when Grok refuses work or the daily limit is used. */
export const useFallbacks = () =>
  useQuery({
    queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/fallbacks", { signal }),
    queryKey: keys.fallbacks,
  });

/** Providers' balances, read from each provider when the page opens. */
export const useTextCredits = (enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/text-credits", { signal }),
    queryKey: keys.credits,
  });

/** Adds cloud generations to one account's limit for today. */
export const useRaiseQuota = () =>
  useMutation({
    mutationFn: (body: { accountId: number; additional: number }) =>
      api.request("POST /api/plugins/cloud/quota", { body }),
  });

/** "12.50 USD", with what is reserved or granted when the provider says. */
export function amountLabel(amount: CloudCreditAmount) {
  const value = (number: number) => `${number.toFixed(2)} ${amount.currency}`;
  const extra = [
    amount.reserved ? `${value(amount.reserved)} reserved` : "",
    amount.keyLimit ? `${value(amount.keySpent ?? 0)} of ${value(amount.keyLimit)} key limit` : "",
  ].filter(Boolean);
  return [value(amount.available), ...extra].join(" · ");
}

/** "3:00 pm" today, or the day when it is later. */
export const resetLabel = (time: string) =>
  new Date(time).toLocaleString("en-AU", {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
  });
