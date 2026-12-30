import { useQuery } from "@tanstack/solid-query";

import { assistantQueries } from "../../data/prompts/assistant";
import { byName } from "../../lib/lists/sort";
import { ready } from "../../queries/client/client";
import { answered, localModel, type MediaModel, useModels } from "../../queries/models/models";
import { presetLabel, presetName } from "./chat-presets";

/** A cloud model as model pickers list it. */
export const cloudModel = (id: string, name: string, caps: MediaModel["caps"]): MediaModel => ({
  id,
  name: name || id,
  state: "resident",
  cloud: true,
  family: "Cloud",
  caps,
});

/** Radiance's chat models and the cloud's, as model pickers list them; `vision` keeps those that read images. */
export function useChatModelLists() {
  const models = useModels();
  const cards = useQuery(() => ({
    ...assistantQueries.models(),
    select: (r: { data?: unknown[] | null }) =>
      (r.data ?? []) as {
        id: string;
        name?: string;
        cloud?: boolean;
        unreviewed?: boolean;
        disabled?: boolean;
        preset?: { model: string; everyone: boolean };
        capabilities?: { image?: boolean };
      }[],
  }));
  const local = (vision = false): MediaModel[] =>
    answered(models)
      .filter((m) => m.capabilities.kind === "chat" && (!vision || m.capabilities.vision))
      .map(localModel)
      .toSorted(byName);
  const cloud = (vision = false): MediaModel[] =>
    (ready(cards) ?? [])
      .flatMap((m) =>
        m.cloud && !m.preset && (!vision || m.capabilities?.image)
          ? [
              {
                ...cloudModel(m.id, m.name ?? "", {
                  kind: "chat",
                  vision: m.capabilities?.image,
                }),
                unreviewed: m.unreviewed,
                disabled: m.disabled,
              },
            ]
          : [],
      )
      .toSorted(byName);
  return {
    local,
    cloud,
    /** The presets of `list`'s models, each beside its model and named with it: everyone's, and with `own` the account's. */
    presets: (list: MediaModel[], own = false): MediaModel[] =>
      (ready(cards) ?? []).flatMap((m) => {
        const model =
          m.preset && (own || m.preset.everyone) && list.find((x) => x.id === m.preset!.model);
        return model
          ? [
              {
                ...model,
                id: m.id,
                name: presetLabel(m.name ?? presetName(m.id) ?? m.id, model.name),
                comesTo: model.id,
              },
            ]
          : [];
      }),
    name: (id: string) => ready(cards)?.find((m) => m.id === id)?.name ?? presetName(id),
  };
}
