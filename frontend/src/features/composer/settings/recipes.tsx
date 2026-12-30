import { BookmarkPlus, Layers, NotebookText, Save, Trash2 } from "lucide";

import type {
  LibraryRecipe,
  StoreLoRA,
  StoreRecipe,
  StoreRecipeInput,
} from "../../../api/types.gen";
import { sortedBy } from "../../../lib/lists/sort";
import { count } from "../../../lib/values/format";
import { noop, ready } from "../../../queries/client/client";
import { useLoraTitle, useRecipes } from "../../../queries/library/library";
import { useModelNameOrId } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { askText, taken } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem } from "../../../ui/menus/menu";
import { toast } from "../../../ui/notices/toast";
import { undoable } from "../../../ui/notices/undo";
import { useCurrent } from "../draft/current";
import { applyRecipe, composer, draft } from "../draft/draft";
import { request } from "../draft/request";
import { useDeleteRecipe, useLoraNames, useSaveRecipe } from "./queries";

type Combination = Omit<StoreRecipeInput, "name">;

/**
 * Save as Recipe…: asks for a name, then keeps a model, LoRAs and settings under it and says so,
 * with Use in Composer where `use` puts it there.
 */
export function useSaveAsRecipe() {
  const recipes = useRecipes(),
    save = useSaveRecipe(),
    modelName = useModelNameOrId(),
    titleOf = useLoraTitle();
  return (
    r: Combination,
    on: { naming?: () => void; use?: (saved: StoreRecipe) => void } = {},
  ): MenuItem => ({
    label: "Save as Recipe…",
    icon: <Icon of={BookmarkPlus} />,
    disabled: !r.model,
    onSelect: () => {
      on.naming?.();
      askText({
        title: "Save as Recipe",
        label: "Name",
        action: "Save",
        maxLength: 60,
        initial: [modelName(r.model), ...(r.settings.loras ?? []).map((l) => titleOf(l.name))]
          .join(" + ")
          .slice(0, 60)
          .trim(),
        refuse: taken(ready(recipes)?.items),
        run: (name) =>
          void save.mutate({ ...r, name }).then(
            (saved) =>
              toast.success(
                `Saved ${name}`,
                on.use && {
                  duration: 8000,
                  action: { label: "Use in Composer", onClick: () => on.use!(saved) },
                },
              ),
            noop,
          ),
      });
    },
  });
}

/**
 * Rows for the saved recipes of a kind, A–Z, each with LoRAs Only for `model`, which is all of one
 * saved without a model. One whose model or LoRA has gone says so and what replaces it, and `run`
 * gets that closest replacement in its place.
 */
export function useRecipeRows(model: () => string | undefined) {
  const recipes = useRecipes(),
    fits = useLoraNames(model),
    modelName = useModelNameOrId();
  type Run = (r: Pick<StoreRecipe, "model" | "settings">) => void;
  /** Runs the LoRAs `model` takes, all of them until it says which. */
  const only = (loras: StoreLoRA[], run: Run) => {
    const names = ready(fits);
    const fit = loras.filter((l) => !names || names.includes(l.name));
    return {
      short: fit.length < loras.length && `${fit.length} of ${loras.length} fit this model.`,
      disabled: !fit.length,
      onSelect: () => run({ model: "", settings: { loras: fit } }),
    };
  };
  const lorasOnly = (loras: StoreLoRA[], run: Run): MenuItem[] => {
    if (!loras.length) return [];
    const { short, ...row } = only(loras, run);
    return [
      {
        ...row,
        label: "LoRAs Only",
        description: short || "Leaves the model and settings.",
        icon: <Icon of={Layers} />,
      },
    ];
  };
  const about = (r: Pick<StoreRecipe, "model" | "settings">) =>
    [modelName(r.model), r.settings.loras?.length && count(r.settings.loras.length, "LoRA")]
      .filter(Boolean)
      .join(" · ");
  const rows = (kind: string, run: Run): (MenuItem & { recipe: LibraryRecipe })[] =>
    sortedBy(
      (ready(recipes)?.items ?? []).filter((r) => r.kind === kind || !r.model),
      (r) => r.name,
    ).map((r) => {
      const loras = r.settings.loras ?? [];
      const held = loras.length ? count(loras.length, "LoRA") : "";
      if (!r.model) {
        const { short, ...row } = only(loras, run);
        return { ...row, recipe: r, label: r.name, description: short || held };
      }
      const items = lorasOnly(loras, run);
      return {
        recipe: r,
        label: r.name,
        split: !!items.length,
        items: items.length ? items : undefined,
        description: r.closest
          ? `Closest: ${about(r.closest)}`
          : r.gone
            ? "No longer available as saved."
            : about(r),
        onSelect: () =>
          r.gone && !r.closest
            ? void toast.error(r.gone)
            : // What was replaced, unless what the run says of itself takes the notice's place.
              (r.gone && toast(r.gone), run(r.closest ?? r)),
      };
    });
  return { lorasOnly, rows };
}

/**
 * The model and LoRA pickers' Recipes menu: saves the draft's model, LoRAs and settings under a
 * name, and puts a saved recipe or a combination the person often likes, or its LoRAs alone, in the
 * draft, around its prompt. `onDone` closes the picker; `onApplied` is what follows a recipe instead.
 */
export function Recipes(props: { onDone: () => void; onApplied?: () => void }) {
  const recipes = useRecipes(),
    save = useSaveRecipe(),
    remove = useDeleteRecipe(),
    saveAs = useSaveAsRecipe(),
    modelName = useModelNameOrId(),
    titleOf = useLoraTitle();
  const { list, current } = useCurrent();
  const { lorasOnly, rows } = useRecipeRows(() =>
    current()?.caps.loras ? current()!.id : undefined,
  );
  const offers = (model: string) => list().find((p) => p.id === model);
  const apply = (r: Pick<StoreRecipe, "model" | "settings">) => {
    const p = r.model ? offers(r.model) : current();
    if (p) applyRecipe(r, p);
    (props.onApplied ?? props.onDone)();
  };
  /** The draft as a recipe, holding only settings: its model's request without what is this run's. */
  const own = (): Combination => {
    const p = current();
    if (!p) return { kind: composer.kind, model: "", settings: {} };
    const {
      enhance: _enhance,
      enhanceAddOns: _addOns,
      mask: _mask,
      prompt: _prompt,
      speed: _speed,
      upscaleAfter: _after,
      upscaleModel: _upscaler,
      upscaleSize: _to,
      upscaleStrength: _at,
      ...settings
    } = request(draft(), p, 1, draft().seconds);
    return { kind: composer.kind, model: p.id, settings };
  };
  const items = (): MenuItem[] => [
    { ...saveAs(own(), { naming: props.onDone }), description: "Keeps this model and settings." },
    ...rows(composer.kind, apply).map(({ recipe, ...row }, i): MenuItem => ({
      ...row,
      // One whose LoRAs don't fit still opens its own actions.
      ...(row.disabled && { disabled: false, onSelect: undefined }),
      section: i ? undefined : "Saved",
      split: true,
      items: [
        ...(row.items ?? []),
        {
          label: "Update Recipe",
          description: "Takes this model and settings.",
          icon: <Icon of={Save} />,
          disabled: !current(),
          onSelect: () => {
            const { closest: _closest, gone: _gone, ...before } = recipe;
            void save
              .mutate({ ...own(), name: recipe.name })
              .then(
                () => undoable("Recipe updated", () => void save.mutate(before).catch(noop)),
                noop,
              );
          },
        },
        {
          label: "Delete",
          icon: <Icon of={Trash2} />,
          danger: true,
          divider: true,
          onSelect: () => {
            const { closest: _closest, gone: _gone, ...before } = recipe;
            void remove
              .mutate(recipe.name)
              .then(
                () => undoable("Recipe deleted", () => void save.mutate(before).catch(noop)),
                noop,
              );
          },
        },
      ],
    })),
    ...(ready(recipes)?.suggestions ?? [])
      .filter((s) => s.kind === composer.kind)
      .map((s, i): MenuItem => ({
        label: [modelName(s.model), ...(s.settings.loras ?? []).map((l) => titleOf(l.name))].join(
          " + ",
        ),
        description: `Liked ${s.liked} of ${s.rated}.`,
        section: i ? undefined : "Often Liked",
        disabled: !offers(s.model),
        split: true,
        onSelect: () => apply(s),
        items: [
          ...lorasOnly(s.settings.loras ?? [], apply),
          saveAs({ kind: s.kind, model: s.model, settings: s.settings }, { naming: props.onDone }),
        ],
      })),
  ];
  return (
    <Menu
      label="Recipes"
      placement="bottom-end"
      wide
      items={items}
      trigger={(p) => (
        <Button variant="ghost" {...p} label="Recipes">
          <Icon of={NotebookText} />
        </Button>
      )}
    />
  );
}
