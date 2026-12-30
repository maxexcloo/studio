import { createMemo } from "solid-js";

import { suits } from "../../app/lora-base";
import { ready } from "../../queries/client/client";
import { useLibraryItems } from "../../queries/library/library";
import { useModels } from "../../queries/models/models";
import { installable, scoped, view } from "./civitai-options";
import { useCivitaiEnums } from "./queries";

/** What this Studio can use from Civitai: the base models its own models and LoRAs take, and what it has. */
export function useMine() {
  const enums = useCivitaiEnums(),
    models = useModels(),
    loras = useLibraryItems(() => "loras");
  const taken = createMemo(() =>
    (ready(models) ?? []).flatMap((m) =>
      (m.loraBases ?? []).map((base) => ({
        base,
        id: m.id,
        kind: m.capabilities.kind,
        name: m.name,
      })),
    ),
  );
  /** Studio's models that run a LoRA made for `base`, only those that make `kind` where one is given. */
  const takers = (base: string, kind?: string) =>
    taken().filter((t) => (!kind || t.kind === kind) && suits(base, t.base));
  /** Whether one of Studio's models runs a LoRA for one of `bases`, as its tile and versions say; nothing for what isn't a LoRA. */
  const works = (type: string, bases: string[]) =>
    installable(type) && taken().length
      ? bases.some((b) => takers(b).length)
        ? "Works Here"
        : "Won't Run Here"
      : undefined;
  const all = () => ready(enums) ?? [];
  const bases = createMemo(() => {
    const have = new Set((ready(loras) ?? []).map((l) => l.source?.baseModel));
    return all().filter((b) => have.has(b) || takers(b).length > 0);
  });
  const page = (url?: string) => Number(/\/models\/(\d+)/.exec(url ?? "")?.[1]);
  /** The Civitai models this Studio has: its installed LoRAs' and those Radiance serves. */
  const pages = createMemo(
    () =>
      new Set(
        [
          ...(ready(loras) ?? []).filter((l) => l.installed).map((l) => page(l.source?.url)),
          ...(ready(models) ?? []).map((m) => page(m.civitai)),
        ].filter(Boolean),
      ),
  );
  const serving = (model: number, kind?: string) =>
    ready(models)?.find(
      (m) =>
        (!kind || m.capabilities.kind === kind) &&
        new RegExp(`/models/${model}(\\D|$)`).test(m.civitai ?? ""),
    );
  const served = (model: number) => serving(model)?.name;
  const settled = () => !enums.isPending && !models.isPending && !loras.isPending;
  return {
    all,
    bases,
    takers,
    works,
    /** The base models the listing asks for: those chosen, else every one. */
    asked: () => (scoped() ? [] : view.bases),
    lora: (id: string | undefined) => (id ? ready(loras)?.find((l) => l.id === id) : undefined),
    loras: () => ready(loras) ?? [],
    /** The name of the model Radiance serves from a Civitai model's page. */
    served,
    /** That model's ID here, where it makes `kind` if one is given. */
    serving: (model: number, kind?: string) => serving(model, kind)?.id,
    /** The family of one of Studio's models. */
    familyOf: (id: string) => ready(models)?.find((m) => m.id === id)?.family,
    /** The installed LoRA that came from a Civitai model's page, whichever version it is. */
    installed: (model: number) =>
      ready(loras)?.find((l) => l.installed && page(l.source?.url) === model),
    /** Whether a version of a Civitai model is installed or served here. */
    has: (model: number) => pages().has(model),
    /** Those models' IDs, once this Studio's models and LoRAs are read. */
    owned: () => (settled() ? [...pages()] : undefined),
    /** Whether this Studio's models and LoRAs are read. */
    settled,
  };
}
export type Mine = ReturnType<typeof useMine>;
