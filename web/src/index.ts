// The data and sync layer the app builds on, on iPhone and the web. Web-only code (the service
// worker and its update flow) imports src/pwa/register.ts itself.
export { api, createClient, StudioError, type StudioClient } from "./api/client.ts";
export {
  useFavourite,
  useMediaItem,
  useMediaList,
  useRestore,
  useTrash,
  useVerdict,
} from "./cache/hooks.ts";
export { keys, queries, type MediaFilter } from "./cache/queries.ts";
export type { Preview } from "./cache/jobs.ts";
export type { StreamState } from "./events/stream.ts";
export { useCancelJob, useFeed, useJob, useSubmitJob } from "./jobs/hooks.ts";
export type { FeedEntry, JobPhase } from "./jobs/lifecycle.ts";
export { mediaSource, origin } from "./platform/http";
export { useNotifications } from "./platform/push";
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
