import { createMemo } from "solid-js";

import { useCivitaiEnums } from "../../queries/civitai";
import { ready } from "../../queries/client";
import { useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { suits } from "./civitai-base";
import { installable, scoped, view } from "./civitai-options";

/** What this Studio can use from Civitai: the base models its own models and LoRAs take, and what it has. */
export function useMine() {
  const enums = useCivitaiEnums(),
    models = useModels(),
    loras = useLibraryItems(() => "loras");
  const taken = createMemo(() =>
    (ready(models) ?? []).flatMap((m) =>
      (m.loraBases ?? []).map((base) => ({ base, id: m.id, name: m.name })),
    ),
  );
  /** Studio's models that run a LoRA made for `base`. */
  const takers = (base: string) => taken().filter((t) => suits(base, t.base));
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
  const serving = (model: number) =>
    ready(models)?.find((m) => new RegExp(`/models/${model}(\\D|$)`).test(m.civitai ?? ""));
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
    /** That model's ID here. */
    serving: (model: number) => serving(model)?.id,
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
