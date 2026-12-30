// The cloud plugin's models and balances, which every model list reads.
import { api } from "../../api/client.ts";
import { queryOptions } from "../cache/options.ts";

/** Every cloud query sits under one root. */
export const cloudKeys = {
  all: ["plugin", "cloud"],
  credits: ["plugin", "cloud", "credits"],
  embedders: ["plugin", "cloud", "embedders"],
  models: ["plugin", "cloud", "models"],
} as const;

export const cloudQueries = {
  /** Text providers' balances, read from each provider when asked (administrators). */
  credits: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/text-credits"),
      queryKey: cloudKeys.credits,
    }),
  /** The models that embed both text and images (administrators). */
  embedders: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/embedding-models"),
      queryKey: cloudKeys.embedders,
    }),
  models: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/cloud/models"),
      queryKey: cloudKeys.models,
      // A gateway that failed once is asked again when the connection returns, not only on reload.
      refetchOnReconnect: (query) => (query.state.status === "error" ? "always" : false),
    }),
};
