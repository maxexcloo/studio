// The data layer: query keys, option factories, cache patching and the event sync over a
// query-core `QueryClient`.
export { composerKeys, composerQueries, type PromptField } from "./cache/composer.ts";
export { cachedMedia, cachedVersions, upsertMedia } from "./cache/media.ts";
export { cachedJob, finished, upsertJob, type Preview } from "./cache/jobs.ts";
export {
  cancelMutation,
  marksMutation,
  reportMutation,
  submitMutation,
  verdictMutation,
  type Verdict,
} from "./cache/mutations.ts";
export { infiniteQueryOptions, mutationOptions, queryOptions } from "./cache/options.ts";
export {
  keys,
  queries,
  queueStatuses,
  type FacetFilter,
  type MediaFilter,
  type Page,
  type SetFilter,
  type TimelineFilter,
} from "./cache/queries.ts";
export { settingsKeys, settingsQueries } from "./cache/settings.ts";
export { feedEntry, jobPhase, type FeedEntry, type JobPhase } from "./jobs/lifecycle.ts";
export { modelName, modelState, preferred, visionModel } from "./models.ts";
export { catalogue } from "./plugins/catalogue.ts";
export { loadRegistry } from "./plugins/registry.ts";
export { underWay } from "./cache/lists.ts";
export { createQueryClient, startSync, type Sync } from "./sync.ts";
export type { Away } from "./events/away.ts";
