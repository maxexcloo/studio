// The data and sync layer the web app builds on. The service worker's page side is in
// src/pwa/register.ts (`studio-web/pwa`).
export { api, createClient, StudioError, type StudioClient } from "./api/client.ts";
export {
  useFavourite,
  useMediaItem,
  useMarks,
  useMediaList,
  useRestore,
  useTrash,
  useVerdict,
} from "./cache/hooks.ts";
export { composerKeys, composerQueries } from "./cache/composer.ts";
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
export type { StreamState } from "./events/stream.ts";
export { useCancelJob, useFeed, useJob, usePreviews, useSubmitJob } from "./jobs/hooks.ts";
export type { FeedEntry, JobPhase } from "./jobs/lifecycle.ts";
export { origin } from "./platform/http";
export { useSignIn, useSignOut } from "./platform/session";
export { catalogue } from "./plugins/catalogue.ts";
export {
  dreamKeys,
  dreamQueries,
  type DreamCard,
  type DreamCards,
  type DreamKind,
  type DreamState,
  type DreamView,
} from "./plugins/dream/queries.ts";
export {
  type ComposerTool,
  type Host,
  type ItemAction,
  type SettingsSection,
  type Space,
  type StudioPlugin,
} from "./plugins/define.ts";
export { loadRegistry, type Registry } from "./plugins/registry.ts";
export {
  StudioProvider,
  useOnline,
  useRegistry,
  useStreamState,
  useStudioEvent,
} from "./provider.tsx";
export { useDisablePush, useEnablePush, usePushStatus, type PushStatus } from "./push.ts";
export { createQueryClient, startSync, type Sync } from "./sync.ts";
