// Generate: the submit label, why a run can't go yet, the time it should take, and sending it as
// one job, or as a comparison of variants through the Compare plugin.
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, submitMutation } from "studio-web";

import { recordSubmit } from "../../settings/recordUsage";
import { useAccess } from "./access";
import { type ComparisonBody, comparisonRun } from "./compare";
import { type Draft, getDraft, useDraft, valueOf } from "./draft";
import { useLoraCatalogue, useModelLoras } from "./loraData";
import type { Profile } from "./models";
import { usePersonModel } from "./people";
import { useComposerProfile } from "./profile";
import { activeLoras, jobBody, type JobBody } from "./request";
import { composerMutations, useSettled } from "./settled";
import { fits, maxSize } from "./size";
import { placeReferences, referenceSlots, slotCapacity } from "./slots";

export const emptyPromptReason = "Describe what you want to create.";
const maxLoras = 8;

/** "≈ 25 s · 2 Credits" from the account's recent runs of this model, or nothing before one. */
function useEstimate(body: JobBody | undefined) {
  const settled = useSettled(body);
  const estimate = useQuery({
    enabled: Boolean(settled?.model),
    queryFn: ({ signal }) => api.request("POST /api/estimate", { body: settled!, signal }),
    queryKey: ["composer", "estimate", settled],
    retry: false,
  }).data;
  if (!estimate) return undefined;
  const seconds = estimate.seconds;
  return (
    [
      seconds !== undefined &&
        (seconds < 60
          ? `≈ ${Math.max(1, Math.round(seconds))} s`
          : `≈ ${Math.round(seconds / 60)} min`),
      estimate.credits && `${estimate.credits} Credits`,
    ]
      .filter(Boolean)
      .join(" · ") || undefined
  );
}

/** Why Studio would refuse the run as set (a reference it can't use, a daily limit), once settled. */
function useProblems(body: JobBody | undefined) {
  const settled = useSettled(body);
  const prompt = (settled?.request as { prompt?: string } | undefined)?.prompt;
  return useQuery({
    enabled: Boolean(settled?.model && prompt?.trim()),
    queryFn: ({ signal }) => api.request("POST /api/jobs/check", { body: settled!, signal }),
    queryKey: ["composer", "check", settled],
    retry: false,
  })
    .data?.problems?.map((problem) => problem.message)
    .join(" ");
}

/** Generate's label: Images where a comparison or the count (chosen, else the model's) makes several. */
export function submitLabel(draft: Draft, profile: Profile | undefined, comparing: boolean) {
  if (comparing) return "Generate Images";
  if (draft.kind === "image" && draft.references.length && !profile?.cloud) return "Edit Image";
  if (draft.kind === "video") return "Generate Video";
  return (Number(valueOf(draft.settings, profile, "n")) || 1) > 1
    ? "Generate Images"
    : "Generate Image";
}

/** The one submit label and blocked reason the compact and full composer share. */
export function useSubmitState() {
  const access = useAccess();
  const { profile, profiles } = useComposerProfile();
  const draft = useDraft((each) => each);
  const catalogue = useLoraCatalogue(Boolean(draft.compare) && draft.loras.length > 0);
  const uploading = useIsMutating({ mutationKey: composerMutations.upload }) > 0;
  const placing = useIsMutating({ mutationKey: composerMutations.galleryReference }) > 0;
  const assisting = useIsMutating({ mutationKey: composerMutations.assistant }) > 0;
  const comparing = Boolean(draft.compare && access.compare && profile);
  const body = profile && !comparing ? jobBody(draft, profile) : undefined;
  const estimate = useEstimate(body);
  const problems = useProblems(body);
  const comparison =
    comparing && profile ? comparisonRun(draft, profile, profiles, catalogue) : undefined;
  const slots = referenceSlots(profile, draft.videoMode);
  const { unused } = placeReferences(draft.references, slots);
  const capacity = slotCapacity(slots);
  const enabledLoras = activeLoras(draft.loras);
  // LoRAs the model doesn't offer stay in the stack, marked unavailable, but can't run; a model
  // that takes no LoRAs offers none, whatever Radiance's list holds.
  const offered = useModelLoras(profile?.loras && !profile.cloud ? profile.id : undefined);
  const unavailable =
    enabledLoras.length > 0 &&
    (profile?.cloud ||
      (!offered.isPending &&
        enabledLoras.some((lora) => !offered.ids.some((each) => each.id === lora.name))));
  const label = submitLabel(draft, profile, comparing);
  const blockedReason =
    (placing ? "Wait for the Gallery reference to finish loading." : undefined) ||
    (!profile
      ? "Choose an available model first."
      : profile.status === "Failed"
        ? "This model isn't ready."
        : !draft.prompt.trim()
          ? emptyPromptReason
          : draft.references.length > capacity && capacity > 0
            ? `This model takes at most ${capacity} reference images. Remove references or choose another model.`
            : unused.length
              ? "Some references don't fit this model's slots. Remove them or choose another model."
              : profile.maxPixels &&
                  !fits(valueOf(draft.settings, profile, "size"), profile.maxPixels)
                ? `This model makes images up to ${maxSize(profile.maxPixels)}. Choose a smaller size.`
                : enabledLoras.length > maxLoras
                  ? `This model takes at most ${maxLoras} enabled LoRAs. Disable or remove LoRAs, or choose another model.`
                  : unavailable
                    ? "Some LoRAs aren't available for this model. Disable or remove them, or choose another model."
                    : comparison?.blockedReason) ||
    (uploading
      ? "Wait for the reference upload to finish."
      : assisting
        ? "Wait for the prompt assistant to finish."
        : problems || undefined);
  return { assisting, blockedReason, estimate, label };
}

/** The draft on the model a run naming people moves to, without settings tuned to its own. */
function personBody(draft: Draft, keeper: Profile) {
  const {
    guidance_scale: _guidance,
    num_inference_steps: _steps,
    quality: _quality,
    sampler: _sampler,
    ...settings
  } = draft.settings;
  return jobBody({ ...draft, model: keeper.id, settings }, keeper);
}

/** Sends the draft as it is now: one job, or one comparison; the draft stays for the next run. */
export function useSubmit(onSubmitted: (result: { comparison?: number; job?: number }) => void) {
  const access = useAccess();
  const client = useQueryClient();
  const { profile, profiles } = useComposerProfile();
  const person = usePersonModel();
  const catalogue = useLoraCatalogue();
  const single = useMutation({ ...submitMutation(client), meta: { inlineError: true } });
  const compare = useMutation({
    meta: { inlineError: true },
    mutationFn: (body: ComparisonBody) =>
      api.request("POST /api/plugins/compare/comparisons", { body }),
    onSuccess: (queued) => onSubmitted({ comparison: queued.id }),
  });
  const comparing = useDraft((draft) => Boolean(draft.compare)) && access.compare;
  const active = comparing ? compare : single;
  return {
    error: active.error,
    isPending: single.isPending || compare.isPending,
    submit() {
      const draft = getDraft();
      if (!profile) return;
      if (draft.compare && access.compare) {
        const run = comparisonRun(draft, profile, profiles, catalogue);
        if (run.body) recordSubmit(false, compare.mutateAsync(run.body));
      } else {
        const sent = single.mutateAsync(
          person ? personBody(draft, person.profile) : jobBody(draft, profile),
        );
        recordSubmit(Boolean(draft.parentId), sent);
        sent.then(
          (job) => onSubmitted({ job: job.id }),
          () => {},
        );
      }
    },
  };
}
