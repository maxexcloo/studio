import { BookmarkPlus, NotebookText, Save, Trash2 } from "lucide";

import type { LibraryRecipe, StoreRecipe, StoreRecipeInput } from "../../api/types.gen";
import { count } from "../../lib/format";
import { sortedBy } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { noop, ready } from "../../queries/client";
import { useDeleteRecipe, useLoraTitle, useRecipes, useSaveRecipe } from "../../queries/library";
import { useModelNameOrId } from "../../queries/models";
import { Button } from "../../ui/button";
import { askText, confirmAction, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { applyRecipe, composer, draft } from "./draft";
import { request } from "./request";
import { useCurrent } from "./submit";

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
 * Rows for the saved recipes of a kind, A–Z. One whose model or LoRA has gone says so, and asks
 * before `run` gets its closest replacement in its place.
 */
export function useRecipeRows() {
  const recipes = useRecipes(),
    modelName = useModelNameOrId();
  return (kind: string, run: (r: StoreRecipe) => void): (MenuItem & { recipe: LibraryRecipe })[] =>
    sortedBy(
      (ready(recipes)?.items ?? []).filter((r) => r.kind === kind),
      (r) => r.name,
    ).map((r) => {
      const loras = r.settings.loras?.length ?? 0;
      return {
        recipe: r,
        label: r.name,
        description: r.gone
          ? "No longer available as saved."
          : [modelName(r.model), loras ? count(loras, "LoRA") : ""].filter(Boolean).join(" · "),
        onSelect: () =>
          r.gone && !r.closest
            ? void toast.error(r.gone)
            : r.closest
              ? confirmAction({
                  title: "Use the Closest Replacement?",
                  body: r.gone!,
                  action: "Use Closest",
                  run: () => run(r.closest!),
                })
              : run(r),
      };
    });
}

/**
 * The model picker's Recipes menu: saves the draft's model, LoRAs and settings under a name, and
 * puts a saved recipe or a combination the person often likes in the draft, around its prompt.
 */
export function Recipes(props: { onDone: () => void }) {
  const recipes = useRecipes(),
    save = useSaveRecipe(),
    remove = useDeleteRecipe(),
    saveAs = useSaveAsRecipe(),
    rows = useRecipeRows(),
    modelName = useModelNameOrId(),
    titleOf = useLoraTitle();
  const { list, current } = useCurrent();
  const offers = (model: string) => list().find((p) => p.id === model);
  const apply = (r: Pick<StoreRecipe, "model" | "settings">) => {
    const p = offers(r.model);
    if (p) applyRecipe(r, p);
    props.onDone();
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
      ...settings
    } = request(draft(), p, 1, draft().seconds);
    return { kind: composer.kind, model: p.id, settings };
  };
  const items = (): MenuItem[] => [
    { ...saveAs(own(), { naming: props.onDone }), description: "Keeps this model and settings." },
    ...rows(composer.kind, apply).map(({ recipe, ...row }, i): MenuItem => ({
      ...row,
      section: i ? undefined : "Saved",
      split: true,
      items: [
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
