import { api } from "../../api/client.ts";
import { queryOptions } from "../../cache/options.ts";

/** Every cloud query sits under one root; `cloud.quota` keeps the day's use current. */
export const cloudKeys = {
  credits: ["plugin", "cloud", "credits"],
  fallbacks: ["plugin", "cloud", "fallbacks"],
  models: ["plugin", "cloud", "models"],
  usage: ["plugin", "cloud", "usage"],
} as const;

export const cloudQueries = {
  /** Text providers' balances, read from each provider when asked (administrators). */
  credits: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/text-credits", { signal }),
      queryKey: cloudKeys.credits,
    }),
  /** The local model each cloud kind runs on when the cloud refuses work or the limit is used. */
  fallbacks: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/fallbacks", { signal }),
      queryKey: cloudKeys.fallbacks,
    }),
  models: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/models", { signal }),
      queryKey: cloudKeys.models,
      // A gateway that failed once is asked again when the connection returns, not only on reload.
      refetchOnReconnect: (query) => (query.state.status === "error" ? "always" : false),
    }),
  /** The account's cloud generations today against its daily limit. */
  usage: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/cloud/usage", { signal }),
      queryKey: cloudKeys.usage,
    }),
};
