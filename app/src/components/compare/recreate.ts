// Recreate in Composer: the comparison's prompt, its first variant's model and settings, and its
// other models to compare against, then Create.
import { router } from "expo-router";
import type { JSONValue } from "studio-web/types";

import { useCompareActions } from "@/data/compare";
import { useProfiles } from "@/data/compose";
import { setModel, setPrompt, setSettings, toggleCompare, useCompose } from "@/state/compose";

export function useRecreate() {
  const { template } = useCompareActions();
  const { profiles } = useProfiles();
  const compose = useCompose();
  return async (id: number) => {
    const input = await template(id);
    const [first, ...others] = input.variants ?? [];
    const main = profiles.find((profile) => profile.id === first?.model);
    if (main) {
      setModel(main);
      // A variant's own prompt (a prompt comparison) leads; the rest are generation fields.
      const { prompt: _prompt, ...settings } = (first?.settings ?? {}) as Record<string, JSONValue>;
      setSettings(settings);
      for (const variant of others)
        if (
          variant.model !== main.id &&
          profiles.some((profile) => profile.id === variant.model) &&
          !compose.compare.includes(variant.model)
        )
          toggleCompare(variant.model);
    }
    setPrompt(input.prompt);
    router.navigate("/create");
  };
}
