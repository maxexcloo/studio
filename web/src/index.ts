// The data and sync layer the web app builds on. The service worker's page side is in
// src/pwa/register.ts (`studio-web/pwa`).
export { api, createClient, StudioError, type StudioClient, unreachable } from "./api/client.ts";
export {
  useFavourite,
  useMarks,
  useMediaList,
  useRestore,
  useTrash,
  useVerdict,
} from "./cache/hooks.ts";
export { composerKeys, composerQueries, type PromptField } from "./cache/composer.ts";
export { submitMutation } from "./cache/mutations.ts";
export {
  keys,
  queries,
  type FacetFilter,
  type MediaFilter,
  type SetFilter,
  type TimelineFilter,
} from "./cache/queries.ts";
export type { Preview } from "./cache/jobs.ts";
export { settingsKeys, settingsQueries } from "./cache/settings.ts";
export { useCancelJob, useJob, usePreviews, useSubmitJob } from "./jobs/hooks.ts";
export type { FeedEntry } from "./jobs/lifecycle.ts";
export { catalogue } from "./plugins/catalogue.ts";
export {
  dreamKeys,
  dreamQueries,
  keepRateMinimum,
  type DreamCard,
  type DreamCards,
  type DreamKind,
  type DreamState,
} from "./plugins/dream/queries.ts";
export { loadRegistry } from "./plugins/registry.ts";
export { StudioProvider, useStreamState } from "./provider.tsx";
export { useAccess } from "./access.ts";
export {
  modelGroups,
  modelName,
  modelState,
  object,
  ofKind,
  preferred,
  readsNegative,
  useChatModel,
  useCloudFallbacks,
  useCloudUsage,
  useFamilyLabel,
  useModelName,
  useProfiles,
  useVisionModel,
  type Kind,
  type Profile,
} from "./models.ts";
export { useDisablePush, useEnablePush, usePushStatus, type PushStatus } from "./push.ts";
export { useSignOut } from "./session.ts";
export { createQueryClient, startSync, type Sync } from "./sync.ts";
