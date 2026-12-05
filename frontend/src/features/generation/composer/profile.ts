// The model the draft runs on: the one picked, else Studio's default for the output (Settings ›
// Where Work Runs), else the first ready model of that output.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { composerQueries } from "studio-web";

import { type Draft, setDraft, useDraft } from "./draft";
import { type Kind, type Profile, useProfiles } from "./models";

export const useWork = () => useQuery(composerQueries.work()).data;

export function defaultProfile(profiles: Profile[], kind: Kind, work: ReturnType<typeof useWork>) {
  const chosen = kind === "image" ? work?.imageModel : work?.videoModel;
  const ofKind = profiles.filter((profile) => profile.kind === kind);
  return (
    ofKind.find((profile) => profile.id === chosen) ??
    ofKind.find((profile) => profile.group === "Ready") ??
    ofKind[0]
  );
}

/** The draft's model and the models of its output; `following` while it runs on the default. */
export function useComposerProfile() {
  const { error, isPending, profiles } = useProfiles();
  const work = useWork();
  const kind = useDraft((draft) => draft.kind);
  const model = useDraft((draft) => draft.model);
  const listed = JSON.stringify(profiles);
  return useMemo(() => {
    const ofKind = profiles.filter((profile) => profile.kind === kind);
    const picked = ofKind.find((profile) => profile.id === model);
    return {
      error,
      following: !picked,
      isPending,
      ofKind,
      profile: picked ?? defaultProfile(profiles, kind, work),
      profiles,
      work,
    };
  }, [listed, kind, model, work, isPending, error]);
}

/**
 * Moves the draft to `profile`: the model's own defaults take over again, keeping the prompt,
 * negative prompt, references and LoRAs, with Studio's video length for a video.
 */
export function selectModel(profile: Profile, videoSeconds?: number) {
  setDraft((draft): Draft => {
    const { negative_prompt } = draft.settings;
    return {
      ...draft,
      model: profile.id,
      settings: {
        ...(negative_prompt && { negative_prompt }),
        ...(profile.kind === "video" && videoSeconds && { seconds: videoSeconds }),
      },
    };
  });
}
