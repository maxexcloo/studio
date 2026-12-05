import { useQueryClient } from "@tanstack/react-query";

import type { MediaItem } from "../../../shared/media";
import {
  type Models,
  type Profile,
  isCloudProfile,
  loraStrengthSweep,
} from "../../../shared/profiles";
import { useRemembered } from "../auth/useRemembered";
import { mediaDraft } from "../gallery/useMediaAction";
import {
  type Draft,
  defaultProfile,
  initialInput,
  inputForProfile,
  modelsQuery,
  useGenerationActions,
} from "../generation/GenerationProvider";
import { compatibleLoras, loraInfoQuery } from "../generation/LoraPicker";
import { useOpenComposer } from "../generation/openComposer";
import {} from "../generation/payload";
import { moreSeeds, ownSeed, randomSeed, setVariants } from "./inputs";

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
