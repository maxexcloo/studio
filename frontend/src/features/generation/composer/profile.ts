// The model the draft runs on: the one picked, else Studio's default for the output (Settings ›
// Settings › Defaults), else the first ready model of that output.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { composerQueries } from "studio-web";

import { type Draft, setDraft, useDraft } from "./draft";
import { type Kind, type Profile, ofKind, useProfiles } from "./models";

export const useWork = () => useQuery(composerQueries.work()).data;

export function defaultProfile(profiles: Profile[], kind: Kind, work: ReturnType<typeof useWork>) {
  const chosen = kind === "image" ? work?.imageModel : work?.videoModel;
  const offered = ofKind(profiles, kind);
  return (
    offered.find((profile) => profile.id === chosen) ??
    offered.find((profile) => profile.group === "Ready") ??
    offered[0]
  );
}

/** The draft's model and the models of its output; `following` while it runs on the default. */
export function useComposerProfile() {
  const { error, isPending, profiles } = useProfiles();
  const work = useWork();
  const kind = useDraft((draft) => draft.kind);
  const model = useDraft((draft) => draft.model);
  return useMemo(() => {
    const offered = ofKind(profiles, kind);
    const picked = offered.find((profile) => profile.id === model);
    return {
      error,
      following: !picked,
      isPending,
      ofKind: offered,
      profile: picked ?? defaultProfile(profiles, kind, work),
      profiles,
      work,
    };
  }, [profiles, kind, model, work, isPending, error]);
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
