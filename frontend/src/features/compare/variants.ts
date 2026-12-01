import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { compareVariants, letter } from "../../../../shared/compare";
import {
  activeLora,
  isCloudProfile,
  loraName,
  loraStrengthSweep,
  profileNameParts,
} from "../../../../shared/profiles";
import { selectedResolution } from "../../../../shared/resolution";
import { post } from "../../api";
import type { GenerationInput, MediaItem, Models, Profile } from "../../types";
import { useRemembered } from "../auth/useRemembered";
import { galleryKey } from "../gallery/queries";
import { mediaDraft } from "../gallery/useMediaAction";
import { submitBlockedReason } from "../generation/GenerationEditor";
import {
  type Draft,
  type DraftSubmission,
  defaultProfile,
  initialInput,
  inputForProfile,
  modelsQuery,
  useDraft,
  useGeneration,
  useGenerationActions,
} from "../generation/GenerationProvider";
import { compatibleLoras, loraInfoQuery } from "../generation/LoraPicker";
import { useOpenComposer } from "../generation/openComposer";
import {
  generationInput,
  generationLoras,
  isProfile,
  profileForBackend,
  profileName,
  referenceAsset,
  referenceDetails,
  usesNegative,
} from "../generation/payload";
import { queueQuery } from "../generation/Queue";
import {
  draftVariants,
  moreSeeds,
  ownSeed,
  randomSeed,
  runSeeds,
  setVariants,
  variantLabels,
} from "./inputs";
import type { Comparison } from "./queries";

const fitsComparison = (count: number) =>
  count >= compareVariants.min && count <= compareVariants.max;

/**
 * `input` on `profile` with that profile's own settings, keeping the seed and, where the profile
 * offers the same size tier, the size.
 */
function modelInput(input: GenerationInput, profile: Profile): GenerationInput {
  const tier = selectedResolution(input, profile);
  return {
    ...inputForProfile(input, profile),
    seed: input.seed,
    ...(tier && { width: input.width, height: input.height, resolutionTier: tier }),
  };
}

/** Each variant the composer's draft compares as it runs, its models looked up in `profiles`. */
const variantsOf = (draft: Draft, profiles: Profile[]) =>
  draftVariants(draft, (input, profileId) => {
    const profile = profiles.find((each) => isProfile(each, profileId));
    return profile && modelInput(input, profile);
  });

/** Removes a set variant; one left ends the comparison. */
export const removeVariant = (draft: Draft, profiles: Profile[], index: number) =>
  setVariants(
    draft,
    variantsOf(draft, profiles).filter((_, each) => each !== index),
  );

/** The local image model a LoRA's test runs on: the default where it fits, else the first that does. */
export function loraTestProfile(
  models: Models | undefined,
  loras: Parameters<typeof compatibleLoras>[1] | undefined,
  name: string,
) {
  if (!loras || loras[name]?.hidden) return;
  const suits = (profile?: Profile) =>
    Boolean(
      profile &&
      profile.kind === "image" &&
      profile.ready !== false &&
      !isCloudProfile(profile) &&
      profile.capabilities.lora &&
      compatibleLoras(profile, loras).includes(name),
    );
  const preferred = defaultProfile(models, "image");
  return suits(preferred) ? preferred : models?.profiles.find(suits);
}

/** The composer's comparison: its variants, their labels and why it can't run yet, if it can't. */
export function useDraftComparison() {
  const { profiles, models } = useGeneration();
  const draft = useDraft(true);
  const loras = useQuery(loraInfoQuery).data?.loras ?? {};
  return describeComparison(draft, profiles, models.data, loras);
}

function describeComparison(
  draft: Draft,
  profiles: Profile[],
  models: Models | undefined,
  lora: NonNullable<Parameters<typeof compatibleLoras>[1]>,
) {
  const listedProfileOf = (input: GenerationInput) =>
    input.profileId
      ? profiles.find((profile) => isProfile(profile, input.profileId))
      : defaultProfile(models, input.kind);
  const variants = variantsOf(draft, profiles).map((variant) => {
    const { input, references } = variant;
    const hasReferences = Boolean(references.length || input.referenceAssets.length);
    const loras = generationLoras(input, listedProfileOf(input), hasReferences, lora).filter(
      activeLora,
    );
    return { ...variant, input: { ...input, loras } };
  });
  const profileOf = (input: GenerationInput) =>
    profileForBackend(
      listedProfileOf(input),
      input.profileBackend,
      Boolean(input.referenceAssets?.length),
    );
  const labels = variantLabels(variants, {
    profile: (input) => {
      const profile = profileOf(input);
      // The model alone; steps name the speed where variants differ in it.
      return profile ? profileNameParts(profileName(profile))[0] : input.profileId;
    },
    lora: (name) => loraName(name, lora[name]),
  });
  const seeds = runSeeds(variants);
  const keys = variants.map(({ input, references }, index) => {
    const listed = listedProfileOf(input);
    const hasReferences = Boolean(references.length || input.referenceAssets.length);
    const backend = profileForBackend(
      listed,
      input.profileBackend,
      hasReferences,
      input.loras.length > 0,
    );
    const { referenceDetails: _details, ...recipe } = input;
    return JSON.stringify({
      ...recipe,
      seed: seeds[index],
      referenceAssets: references.length
        ? referenceDetails(references, input, backend).map(referenceAsset)
        : input.referenceAssets,
    });
  });
  const blockedReason = !fitsComparison(variants.length)
    ? `Choose ${compareVariants.min}–${compareVariants.max} variants to compare.`
    : variants
        .map(({ input, references }, index) => {
          const reason = submitBlockedReason({
            input,
            profile: listedProfileOf(input),
            references,
            loraMetadata: lora,
          });
          return reason && `Variant ${letter(index)}: ${reason}`;
        })
        .find(Boolean) ||
      (new Set(keys).size < keys.length ? "Change a variant so each one differs." : undefined);
  return { variants, labels, listedProfileOf, blockedReason };
}

/** Queues the composer's variants as one comparison, sharing a seed unless they set their own. */
export function useCompareRun(onQueued: (comparisonId: string) => void) {
  const { profiles, models } = useGeneration();
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: async ({ draft, prepare }: DraftSubmission) => {
      const next = prepare ? await prepare() : draft;
      const loraMetadata = variantsOf(next, profiles).some(({ input }) => input.loras.length)
        ? (await client.ensureQueryData(loraInfoQuery)).loras
        : {};
      const { variants, labels, listedProfileOf, blockedReason } = describeComparison(
        next,
        profiles,
        models.data,
        loraMetadata,
      );
      if (blockedReason) throw new Error(blockedReason);
      return post<Comparison>("/api/comparisons/run", {
        axis: next.compare?.axis,
        sourceComparisonId: next.sourceComparisonId,
        ...(next.sessionId ? { sessionId: next.sessionId } : {}),
        ...(next.parentJobId ? { parentJobId: next.parentJobId } : {}),
        ...(next.parentItemId ? { parentItemId: next.parentItemId } : {}),
        variants: variants.map(({ input, references }, index) => {
          const profile = listedProfileOf(input);
          const hasReferences = Boolean(references.length || input.referenceAssets.length);
          const backend = profileForBackend(
            profile,
            input.profileBackend,
            hasReferences,
            input.loras.length > 0,
          );
          return {
            label: labels[index],
            input: generationInput(
              {
                ...input,
                count: 1,
                negative: usesNegative(backend) ? input.negative : "",
              },
              profile,
              references,
              loraMetadata,
            ),
          };
        }),
      });
    },
    onSuccess: (comparison) => {
      client.setQueryData(["comparison", comparison.id], comparison);
      for (const queryKey of [queueQuery.queryKey, galleryKey, ["comparisons"]])
        void client.invalidateQueries({ queryKey });
      onQueued(comparison.id);
    },
  });
}

/** A saved result's exact settings and seed, as the composer draft that reruns it. */
async function exactDraft(item: MediaItem, client: ReturnType<typeof useQueryClient>) {
  const { draft, seed } = await mediaDraft(item, "image", client);
  return { ...draft, input: { ...draft.input, seed: seed ?? "" } };
}

/**
 * Stages comparisons in the composer: from a result (it and a copy to change), again from a
 * comparison's results (the winner first, from its exact source), from one of them alone (Use
 * This), and Library › Test LoRA's strength sweep.
 */
export function useStageComparison() {
  const { setDraft } = useGenerationActions();
  const client = useQueryClient();
  const openComposer = useOpenComposer();
  const open = (draft: Draft, options?: { returnToSource?: boolean }) => {
    setDraft(draft);
    openComposer(draft.input.kind, options);
  };
  const [seeds] = useRemembered("compare-seeds", "4");
  return {
    // A result's exact settings, compared across seeds from its own.
    fromItem: async (item: MediaItem, prompt?: string) => {
      const draft = await exactDraft(item, client);
      const seed = ownSeed(draft.input.seed) || randomSeed();
      open(
        {
          ...draft,
          input: { ...draft.input, seed, prompt: prompt ?? draft.input.prompt },
          compare: { axis: "Seed", seeds: moreSeeds([], Number(seeds) - 1) },
        },
        { returnToSource: true },
      );
    },
    again: async (
      items: MediaItem[],
      sourceComparisonId?: string,
      options?: { returnToSource?: boolean },
    ) => {
      const drafts = await Promise.all(items.map((item) => exactDraft(item, client)));
      open(setVariants({ ...drafts[0], sourceComparisonId }, drafts), options);
    },
    useThis: async (item: MediaItem) =>
      open(await exactDraft(item, client), { returnToSource: true }),
    testLora: async (name: string, prompt: string) => {
      const [models, info] = await Promise.all([
        client.fetchQuery(modelsQuery),
        client.fetchQuery(loraInfoQuery),
      ]);
      // Library greys Test out where no model can run the LoRA (loraTestProfile).
      const profile = loraTestProfile(models, info.loras, name);
      if (!profile) return;
      // Without the LoRA, then its default and the strengths beside it.
      open({
        sessionId: "",
        operation: "image",
        input: { ...inputForProfile({ ...initialInput, prompt }, profile), loras: [] },
        references: [],
        compare: {
          axis: "LoRA Strength",
          loras: [{ name, strengths: loraStrengthSweep(info.loras[name]).filter(Boolean) }],
          without: true,
        },
      });
    },
  };
}
