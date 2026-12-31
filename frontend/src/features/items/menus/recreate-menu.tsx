import { useNavigate } from "@solidjs/router";
import {
  Blend,
  FileCog,
  Film,
  Hash,
  Image,
  Layers,
  NotebookText,
  PenLine,
  Repeat2,
  Shuffle,
} from "lucide";
import { createSignal } from "solid-js";

import {
  MAX_IMAGE_COUNT,
  type LibraryTemplate,
  type StoreJobInputInput,
  type StoreLoRA,
  type StoreMedia,
  type StoreRecipe,
} from "../../../api/types.gen";
import type { Kind } from "../../../app/gallery/gallery-state";
import { useItemChoices } from "../../../app/items/item-choices";
import { useReviewFirst } from "../../../app/items/review-first";
import { allows, templateGroups } from "../../../app/library/template-menu";
import { canRun } from "../../../data/models/models";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { keyHint } from "../../../lib/keys/shortcuts";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { noop } from "../../../queries/client/client";
import { offered, useMediaModels, useModelName } from "../../../queries/models/models";
import { useCompareRun } from "../../../queries/plugins/compare";
import { askText, chooseRows } from "../../../ui/dialogs/dialogs";
import { Icon, icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import {
  type Batch,
  byLabel,
  choice,
  each,
  forSeveral,
  group,
  menuSection,
} from "../../../ui/menus/menu-items";
import { MAX_LORAS } from "../../composer/draft/draft";
import { useRecreateWithAI } from "../../composer/prompt/write-recreation";
import { useRecipeRows } from "../../composer/settings/recipes";
import { type ChangeAsk } from "../runs/change";
import { type useItemJobs } from "../runs/item-jobs";
import type { useSuggestions } from "../runs/suggestions";
import { ABOUT } from "./about";
import { ideaSections, reviewRow } from "./idea-sections";
import { toggledLora } from "./lora-order";
import type { LoraRow, useLoraRows } from "./lora-rows";
import { modelMenu, unionModels } from "./model-menu";

const COUNTS = [1, 2, 3, 4, 8, 16, 32, MAX_IMAGE_COUNT];

/** Whether Run Again keeps an item's seed, for the session. */
const [sameSeed, setSameSeed] = createSignal(false);

/** The seed Run Again keeps, if it does. */
export const keptSeed = (m: StoreMedia) => (sameSeed() ? { seed: m.settings.seed } : {});

/** More Like This's row, whose submenu holds its settings over the models it can run on. */
export const runMenu = (
  rerun: ReturnType<typeof useItemJobs>["rerun"],
  m: StoreMedia,
  row: MenuItem,
  run: (m: StoreMedia, model?: string, how?: "default" | "original" | "picked") => void,
  settings: MenuItem[],
  can: (m: StoreMedia) => boolean = (x) => !!x.prompt,
): MenuItem => {
  const picked = rerun(m, row, run, can);
  if (picked.disabled) return picked;
  return {
    ...picked,
    split: true,
    items: [
      ...settings,
      // With no other model to run on, its own is the one row under the settings.
      ...group(
        picked.items ?? [
          {
            label: "Original Model",
            onSelect: () => run(m, undefined, "original"),
            several: each((x) => run(x, undefined, "original"), can),
          },
        ],
      ),
    ],
  };
};

/** The settings an item recreates with, as its Recreate menu's rows: Count and Model (where several fit or one is remembered). */
export function useRecreateSettings() {
  const choices = useItemChoices(),
    modelName = useModelName();
  const availableOf = (x: StoreMedia) =>
    x.prompt.trim()
      ? offered(choices.recreateModels(x), choices.recreateModel(x)).map((k) => ({
          ...k,
          name: k.name || modelName(k.id),
        }))
      : [];
  const modelRow = (m: StoreMedia, items: StoreMedia[] = [m]): MenuItem[] => {
    if (!items.some((x) => x.prompt.trim())) return [];
    return modelMenu(
      choices,
      "recreate",
      m,
      (list) => unionModels(list, availableOf),
      undefined,
      items,
    );
  };
  return Object.assign(
    (m: StoreMedia, items: StoreMedia[] = [m]): MenuItem[] => [
      choice(
        "Count",
        <Icon of={Hash} />,
        [...new Set([...COUNTS, choices.count(m)])]
          .sort((a, b) => a - b)
          .map((n) => ({ label: String(n), value: n })),
        choices.count(m),
        (n) => choices.setCount(m, n),
      ),
      ...modelRow(m, items),
    ],
    { modelRow },
  );
}

/**
 * An item's Recreate menu: Count and Check Prompt First; the runs that repeat it (Run Again with Same
 * Seed and Compare Seeds, then the same with one thing swapped: Try LoRA, Try Model and Try
 * Recipe) and More Like This; the change templates A–Z, Custom… and the assistant's suggestions; then
 * Recreate in Composer.
 */
export function useRecreateMenu(ctx: {
  jobs: ReturnType<typeof useItemJobs>;
  suggestions: ReturnType<typeof useSuggestions>;
  templates: () => LibraryTemplate[];
  writing: () => boolean;
  change: (m: StoreMedia, ask: ChangeAsk) => void;
  loras: ReturnType<typeof useLoraRows>;
  /** Opens the composer comparing it on three seeds. */
  compareSeeds: (m: StoreMedia) => void;
  recreateInComposer: (m: StoreMedia) => void;
  lorasInComposer: (m: StoreMedia) => void;
  /** More Like This's row, where the assistant writes it. */
  moreLikeThis?: (m: StoreMedia) => MenuItem;
  /** Whether R and P are bound where the menu shows, as in the viewer. */
  keys?: boolean;
}) {
  const { again, others, recipeTakes, rerunJob, runsAsIs, withRecipe } = ctx.jobs;
  const me = useMe(),
    choices = useItemChoices(),
    recreating = useRecreateSettings(),
    media = useMediaModels(),
    compareRun = useCompareRun(),
    navigate = useNavigate(),
    review = useReviewFirst(),
    ai = useRecreateWithAI();
  // The model whose LoRAs the open Try Recipe goes by, "" for one that takes none.
  const [trying, setTrying] = createSignal("", { ownedWrite: true });
  const recipes = useRecipeRows(trying);
  const comparing = (m: StoreMedia) =>
    hasPlugin(me, "compare") && m.kind !== "audio" && !m.hidden && !!m.model;
  /** Runs the item with each change on its own seed, in one comparison beside it. */
  const compareTo = (
    m: StoreMedia,
    changes: { label: string; extra?: StoreJobInputInput; model?: string }[],
  ) =>
    void compareRun
      .mutate({
        prompt: m.prompt,
        sourceId: m.id,
        mediaIds: [m.id],
        variants: changes.map(({ label, extra, model }) => {
          const { request, ...job } = rerunJob(
            m,
            { seed: m.settings.seed, count: 1, ...extra },
            model,
          );
          return { ...job, label, settings: request };
        }),
      })
      .then(({ id }) => navigate(`/compare/${id}`), noop);
  const lorasOf = (m: StoreMedia) => m.settings.loras ?? [];
  /** Use LoRAs in Composer, which Try LoRA holds, or the composer's section where an item has no Try LoRA. */
  const useInComposer = (m: StoreMedia): MenuItem[] =>
    lorasOf(m).length && me.data?.access.features?.loras !== false
      ? [
          {
            label: "Use LoRAs in Composer",
            icon: icon(Layers),
            onSelect: () => ctx.lorasInComposer(m),
          },
        ]
      : [];
  /** Try LoRA, one press running the item with it or, where it is on, without it. */
  const tryLora = (m: StoreMedia): MenuItem[] => {
    const active = choices.recreateModel(m) ?? m.model;
    const sameModel = active === m.model;
    const model =
      m.kind === "audio" ? undefined : media.loaded(m.kind as Kind).find((x) => x.id === active);
    if (
      !m.prompt ||
      !model?.caps.loras ||
      !canRun(model) ||
      me.data?.access.features?.loras === false
    )
      return [];
    const current = (x: StoreMedia) => (active === x.model ? lorasOf(x) : []);
    const hasActive = (x: StoreMedia, l: StoreLoRA) => current(x).some((o) => o.name === l.name);
    const changed = (x: StoreMedia, l: StoreLoRA): StoreJobInputInput => ({
      seed: x.settings.seed,
      loras: toggledLora(current(x), l),
    });
    // The list is the active model's, so of several it runs on those running on that model.
    const able = (x: StoreMedia) => !!x.prompt && (choices.recreateModel(x) ?? x.model) === active;
    const full = (x: StoreMedia, l: StoreLoRA) =>
      !hasActive(x, l) && current(x).length >= MAX_LORAS;
    const without = (on: boolean) => (on ? { hint: "Without It" } : { hint: undefined });
    const rows = ctx.loras.rows(active, {
      editing: !!m.settings.references?.length,
      lead: sameModel ? lorasOf(m) : [],
      names: sameModel ? m.loraNames : undefined,
      press: (l) => ({
        ...without(hasActive(m, l)),
        disabled: full(m, l),
        onSelect: () => again(m, changed(m, l), active),
        several: ({ items, done }) => {
          const all = items.filter(able),
            on = all.every((x) => hasActive(x, l));
          return {
            ...without(on),
            // Those that have it already stay out while others gain it.
            ...each(
              (x) => again(x, changed(x, l), active),
              (x) => able(x) && !full(x, l) && hasActive(x, l) === on,
            )({ items, done }),
          };
        },
      }),
    });
    const fresh = rows.filter(
      (r): r is LoraRow & { run: StoreLoRA } => !!r.run && !hasActive(m, r.run),
    );
    return [
      {
        label: "Try LoRA",
        description: ABOUT.tryLora,
        icon: icon(Layers),
        onOpen: () => ctx.loras.open(active),
        items: [
          ...rows,
          ...group(useInComposer(m)),
          ...(fresh.length > 1
            ? [
                {
                  ...chooseRows(
                    "Choose LoRAs",
                    comparing(m) ? "Compare" : "Run",
                    fresh,
                    comparing(m)
                      ? (picked) =>
                          compareTo(
                            m,
                            picked.map(({ run }) => ({
                              label: `${run.name} ${run.strength}`,
                              extra: changed(m, run),
                            })),
                          )
                      : undefined,
                  ),
                  divider: true,
                  several: (batch: Batch) =>
                    chooseRows("Choose LoRAs", "Run", forSeveral(fresh, batch)),
                },
              ]
            : []),
        ],
      },
    ];
  };
  const tryModel = (m: StoreMedia): MenuItem[] => {
    const run = (x: StoreMedia, model?: string) => {
      if (model) choices.setModel("recreate", model);
      return again(x, keptSeed(x), model);
    };
    const rows = m.prompt
      ? others(m, run, {
          together: comparing(m)
            ? (picked) =>
                compareTo(
                  m,
                  picked.map((x) => ({ label: x.name, model: x.id })),
                )
            : undefined,
        })
      : [];
    return [
      {
        label: "Try Model",
        icon: icon(FileCog),
        items: rows,
        several: (batch: Batch) => ({ items: others(m, run, { batch }) }),
      },
    ].filter((row) => row.items.length);
  };
  const tryRecipe = (m: StoreMedia): MenuItem[] => {
    // LoRAs alone go by the item's own model, so of several they run on those made with that model.
    const takes = (x: StoreMedia, r: Pick<StoreRecipe, "model">) =>
      r.model ? recipeTakes(x, r) : !!x.prompt && x.model === m.model;
    const rows = (items: StoreMedia[], done?: () => void): MenuItem[] =>
      recipes
        .rows(m.kind, (r) => {
          items.filter((x) => takes(x, r)).forEach((x) => void withRecipe(x, r));
          done?.();
        })
        .map(({ recipe, ...row }) =>
          items.some((x) => takes(x, recipe.closest ?? recipe))
            ? row
            : {
                ...row,
                description: "Takes no source picture.",
                // Its LoRAs may still suit the item's own model.
                disabled: !row.items,
                onSelect: undefined,
              },
        );
    const saved = m.prompt ? rows([m]) : [];
    return saved.length
      ? [
          {
            label: "Try Recipe",
            description: ABOUT.tryRecipe,
            icon: icon(NotebookText),
            onOpen: () =>
              setTrying(
                media.loaded(m.kind as Kind).find((x) => x.id === m.model)?.caps.loras
                  ? m.model
                  : "",
              ),
            items: saved,
            several: ({ items, done }) => ({ items: rows(items, () => done([])) }),
          },
        ]
      : [];
  };
  const menu = (m: StoreMedia, suggest = true, items: StoreMedia[] = [m]): MenuItem[] => {
    const ideas =
      suggest && ctx.writing()
        ? ctx.suggestions.items("recreate", m)
        : { options: [], refresh: [] };
    const groups = ctx.writing()
      ? templateGroups(
          ctx.templates().filter((t) => allows(t, "recreate")),
          (t) => ({ onSelect: () => ctx.change(m, { template: t.id, name: t.name }) }),
        )
      : [];
    const settings: MenuItem[] = menuSection([
      ...recreating(m, items),
      ...(ctx.writing() ? [reviewRow(review)] : []),
    ]);
    const custom: MenuItem = {
      label: "Custom…",
      description: "Runs it again with your change.",
      icon: icon(PenLine),
      disabled: !m.prompt,
      onSelect: () =>
        askText({
          title: "Custom Change",
          label: "Change",
          action: "Recreate",
          placeholder: "Make it night, keep the framing — or list several changes/prompts",
          long: true,
          enter: true,
          run: (change) => ctx.change(m, { change }),
        }),
    };
    const canRunAgain = (x: StoreMedia) =>
      !!x.prompt && (runsAsIs(x) || choices.hasRecreateModel(x));
    const againRow: MenuItem = {
      label: "Run Again",
      description: ABOUT.runAgain,
      icon: icon(Shuffle),
      hint: ctx.keys ? keyHint(SHORTCUTS.Viewer.again.keys) : undefined,
      disabled: !canRunAgain(m),
      onSelect: () => again(m, keptSeed(m)),
      several: each(
        // oxlint-disable-next-line solid/reactivity -- runs from the dialog the row opens
        (x) => again(x, keptSeed(x)),
        canRunAgain,
      ),
      // A clip of sound records no seed to run again with.
      ...(m.kind !== "audio" && {
        split: true,
        items: [
          {
            label: "Same Seed",
            description: ABOUT.sameSeed,
            checked: sameSeed() && !!m.settings.seed,
            toggle: true,
            disabled: !m.settings.seed,
            onSelect: () => setSameSeed((on) => !on),
            // It keeps the seed of each item that has one.
            several: ({ items }: Batch) => {
              const seeded = items.some((x) => x.settings.seed);
              return { checked: sameSeed() && seeded, disabled: !seeded };
            },
          },
          ...(hasPlugin(me, "compare") && m.kind === "image"
            ? [
                {
                  divider: true,
                  label: "Compare Seeds",
                  description: "Compares it on three seeds.",
                  icon: icon(Blend),
                  onSelect: () => ctx.compareSeeds(m),
                },
              ]
            : []),
        ],
      }),
    };
    const loras = tryLora(m);
    const runs: MenuItem[] = [
      againRow,
      ...loras,
      ...tryModel(m),
      ...tryRecipe(m),
      ...(m.kind !== "audio" && ctx.moreLikeThis ? [ctx.moreLikeThis(m)] : []),
    ];
    const aiRows: MenuItem[] = !m.prompt.trim()
      ? byLabel([
          ...(ai.available("image")
            ? [
                {
                  label: "Recreate Image With AI",
                  icon: icon(Image),
                  split: true,
                  onSelect: () => ai.run(m, true, undefined, "image"),
                  items: byLabel([
                    {
                      label: m.kind === "video" ? "Prompt & Opening Frame" : "Prompt & Image",
                      description:
                        m.kind === "video"
                          ? "Uses its opening frame."
                          : "Describes and references it.",
                      onSelect: () => ai.run(m, true, undefined, "image"),
                    },
                    {
                      label: "Prompt Only",
                      description: "Writes a prompt from it alone.",
                      onSelect: () => ai.run(m, false, undefined, "image"),
                    },
                  ]),
                },
              ]
            : []),
          ...(ai.available("video")
            ? [
                {
                  label: "Recreate Video With AI",
                  icon: icon(Film),
                  split: true,
                  onSelect: () => ai.run(m, true, undefined, "video"),
                  items: byLabel([
                    {
                      label: m.kind === "video" ? "Prompt & Start Frame" : "Prompt & Image",
                      description:
                        m.kind === "video"
                          ? "Starts from its opening frame."
                          : "Starts from this image.",
                      onSelect: () => ai.run(m, true, undefined, "video"),
                    },
                    {
                      label: "Prompt Only",
                      description: "Writes a video prompt alone.",
                      onSelect: () => ai.run(m, false, undefined, "video"),
                    },
                  ]),
                },
              ]
            : []),
        ])
      : [];
    const composer: MenuItem[] = [
      {
        label: "Recreate in Composer",
        description: ABOUT.toComposer,
        icon: icon(Repeat2),
        hint: ctx.keys ? keyHint(SHORTCUTS.Viewer.composer.keys) : undefined,
        // An uploaded clip has no text or settings to take there.
        disabled: m.kind === "audio" && !m.prompt,
        onSelect: () => ctx.recreateInComposer(m),
      },
      ...(loras.length ? [] : useInComposer(m)),
    ];
    // A clip is one a request, spoken or sung as written, so it has no count and no written change.
    if (m.kind === "audio") {
      const audioModel = recreating.modelRow(m, items);
      return [...audioModel, ...(audioModel.length ? group(runs) : runs), ...group(composer)];
    }
    return [
      ...aiRows,
      ...(aiRows.length ? group(settings) : settings),
      ...group(runs),
      ...(m.prompt ? ideaSections(groups, ideas, custom) : group([custom])),
      ...group(composer),
    ];
  };
  /** Default Recreate action when clicking the label directly: Run Again, else AI recreate or Composer. */
  const defaultRun = (m: StoreMedia): (() => void) | undefined => {
    if (m.prompt.trim()) return () => void again(m, keptSeed(m));
    if (ai.available("image")) return () => ai.run(m, true, undefined, "image");
    if (m.kind !== "audio") return () => ctx.recreateInComposer(m);
    return undefined;
  };
  return Object.assign(menu, { defaultRun });
}
