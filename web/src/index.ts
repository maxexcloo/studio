// The data and sync layer the React app builds on; core.ts (`studio-web/core`) is its
// framework-neutral part. The service worker's page side is in
// src/pwa/register.ts (`studio-web/pwa`).
export { api, createClient, StudioError, type StudioClient, unreachable } from "./api/client.ts";
export * from "./core.ts";
export {
  useMarks,
  useMediaList,
  useReport,
  useRestore,
  useStar,
  useTrash,
  useVerdict,
} from "./cache/hooks.ts";
export { useCancelJob, useJob, usePreviews, useSubmitJob } from "./jobs/hooks.ts";
export {
  dreamKeys,
  dreamQueries,
  keepRateMinimum,
  type DreamCard,
  type DreamCards,
  type DreamKind,
  type DreamState,
} from "./plugins/dream/queries.ts";
export { StudioProvider, useStreamState } from "./provider.tsx";
export { useAccess } from "./access.ts";
export {
  useChatModel,
  useCloudFallbacks,
  useCloudUsage,
  useFamilyLabel,
  useModelName,
  useProfiles,
  useVisionModel,
} from "./model-hooks.ts";
export { useDisablePush, useEnablePush, usePushStatus, type PushStatus } from "./push.ts";
export { useSignOut } from "./session.ts";
