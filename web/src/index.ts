// The data, sync and PWA layer a UI library builds on.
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
export { pageLifecycle, useOnline } from "./platform/network.ts";
export { catalogue } from "./plugins/catalogue.ts";
export {
  definePlugin,
  type ComposerTool,
  type Host,
  type ItemAction,
  type SettingsSection,
  type Space,
  type StudioPlugin,
} from "./plugins/define.ts";
export { loadRegistry, type Registry } from "./plugins/registry.ts";
export { StudioProvider, useRegistry, useStreamState, useStudioEvent } from "./provider.tsx";
export { useDisablePush, useEnablePush, usePushStatus, type PushStatus } from "./pwa/push.ts";
export { navigateToUpdate, registerServiceWorker, useUpdateReady } from "./pwa/register.ts";
export { createQueryClient, startSync, type Sync } from "./sync.ts";
