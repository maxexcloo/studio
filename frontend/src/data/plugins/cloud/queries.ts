import { api } from "../../../api/client.ts";
import { queryOptions } from "../../cache/options.ts";

/** Every cloud query sits under one root. */
const cloudKeys = {
  credits: ["plugin", "cloud", "credits"],
  models: ["plugin", "cloud", "models"],
  usage: ["plugin", "cloud", "usage"],
} as const;

export const cloudQueries = {
  /** Text providers' balances, read from each provider when asked (administrators). */
  credits: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/text-credits"),
      queryKey: cloudKeys.credits,
    }),
  models: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/models"),
      queryKey: cloudKeys.models,
      // A gateway that failed once is asked again when the connection returns, not only on reload.
      refetchOnReconnect: (query) => (query.state.status === "error" ? "always" : false),
    }),
  /** The account's cloud generations today against its daily limit. */
  usage: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/usage"),
      queryKey: cloudKeys.usage,
    }),
};
