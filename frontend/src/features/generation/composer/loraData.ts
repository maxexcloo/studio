// What the composer knows about LoRAs: the adapters Radiance offers a model, each adapter's Library
// catalogue entry (name, family, trigger words, strengths, hidden, speed) and the account's
// ratings. The Library plugin's events refresh them.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { libraryQueries } from "studio-web/library";
import type { JSONValue } from "studio-web/types";

import { useAllEntries } from "../../library/entries";
import { useAccess } from "./access";
import { type Profile, object } from "./models";

export type LoraInfo = {
  name: string;
  description: string;
  family?: string;
  hidden: boolean;
  triggers: string[];
  /** The suggested strength range and default, where the catalogue gives them. */
  range?: [number, number];
  strength?: number;
  source?: string;
  /** A speed LoRA, which a model's recipe applies rather than a person choosing it. */
  speed?: boolean;
};

const words = (value: JSONValue | undefined) =>
  Array.isArray(value) ? value.filter((word): word is string => typeof word === "string") : [];
const number = (value: JSONValue | undefined) => (typeof value === "number" ? value : undefined);
const text = (value: JSONValue | undefined) =>
  typeof value === "string" && value.trim() ? value : undefined;

/** The adapters Radiance offers `model` with the family their catalogue entry names. */
export function useModelLoras(model: string | undefined) {
  const { loras } = useAccess();
  const list = useQuery({
    ...libraryQueries.loras(model ?? ""),
    enabled: loras && Boolean(model),
  });
  const ids = useMemo(
    () =>
      (list.data?.data ?? []).flatMap((each) => {
        const id = text(object(each ?? {}).id);
        return id ? [{ family: text(object(each ?? {}).family), id }] : [];
      }),
    [list.data],
  );
  return { error: list.error, ids, isPending: list.isPending && loras && Boolean(model) };
}

/**
 * The model whose LoRA list stands for Radiance's: Radiance lists adapters per model, cold ones
 * included, so any local image model will do, a ready one first.
 */
export function loraListModel(profiles: Pick<Profile, "cloud" | "group" | "id" | "kind">[]) {
  const local = profiles.filter(
    (profile) => profile.kind === "image" && !profile.cloud && profile.group !== "Unavailable",
  );
  return (local.find((profile) => profile.group === "Ready") ?? local[0])?.id;
}

/** Every catalogue entry by adapter name, its pages loading one after another. */
export function useLoraCatalogue(enabled = true) {
  const access = useAccess();
  const { items } = useAllEntries("loras", enabled && access.loras);
  return useMemo(() => {
    const catalogue = new Map<string, LoraInfo>();
    for (const entry of items) {
      const data = object(entry.data);
      const civitai = object(data.civitai);
      const range = Array.isArray(data.strengthRange) ? data.strengthRange : undefined;
      const [min, max] = [number(range?.[0]), number(range?.[1])];
      catalogue.set(entry.id, {
        description: entry.description,
        ...((text(data.family) ?? text(data.base)) && {
          family: text(data.family) ?? text(data.base),
        }),
        hidden: data.hidden === true,
        name: entry.name,
        ...(min !== undefined && max !== undefined && { range: [min, max] as [number, number] }),
        ...(text(data.source) && { source: text(data.source) }),
        ...(number(data.strength) !== undefined && { strength: number(data.strength) }),
        speed: data.role === "speed",
        triggers: words(data.triggers).length
          ? words(data.triggers)
          : words(
              object(
                (Array.isArray(civitai.modelVersions) ? civitai.modelVersions : []).find(
                  (version) => object(version).id === data.versionId,
                ),
              ).trainedWords,
            ),
      });
    }
    return catalogue;
  }, [items]);
}

/** Each LoRA's trigger words, which a run adds to its prompt. */
export function useTriggerWords(enabled: boolean) {
  const catalogue = useLoraCatalogue(enabled);
  return useMemo(
    () => new Map([...catalogue].map(([name, info]) => [name, info.triggers] as const)),
    [catalogue],
  );
}

/** The account's LoRA ratings, "like" or "dislike" by adapter name. */
export function useLoraRatings() {
  const { loras } = useAccess();
  const items = useQuery({ ...libraryQueries.loraRatings(), enabled: loras }).data?.items;
  return useMemo(
    () => new Map((items ?? []).flatMap((item) => (item.rating ? [[item.name, item.rating]] : []))),
    [items],
  );
}

/** The account's use of each LoRA by adapter name: its run count and newest result. */
export function useLoraUsage() {
  const { loras } = useAccess();
  const items = useQuery({ ...libraryQueries.loraUsage(), enabled: loras }).data?.items;
  return useMemo(() => new Map((items ?? []).map((item) => [item.name, item] as const)), [items]);
}
