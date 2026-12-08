import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { useRemembered } from "../auth/useRemembered";
import type { Profile } from "../generation/composer/models";

/**
 * An action menu's Model, remembered as `name` and shared by every surface showing the menu:
 * Automatic runs on `automatic`; a chosen model runs while it is one of `models`.
 */
export function useModelChoice(name: string, models: Profile[], automatic: Profile | undefined) {
  const [chosen, choose] = useRemembered(name, "");
  const picked = models.find((model) => model.id === chosen);
  const option = (id: string, label: string): Action => ({
    id: `${name}:${id || "automatic"}`,
    label,
    selected: (picked?.id ?? "") === id,
    keepOpen: true,
    onClick: () => choose(id),
  });
  const setting: Action = {
    id: name,
    label: "Model",
    icon: icons.profile,
    menu: [[option("", "Automatic"), ...models.map((model) => option(model.id, model.name))]],
  };
  return { model: picked ?? automatic, settings: models.length > 1 ? [setting] : [] };
}
