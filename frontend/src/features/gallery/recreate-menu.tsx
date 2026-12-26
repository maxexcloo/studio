import { Blend, Hash, Layers, PenLine, Repeat2, Shuffle, WandSparkles } from "lucide";
import { createSignal } from "solid-js";

import { MAX_IMAGE_COUNT, type LibraryTemplate, type StoreMedia } from "../../api/types.gen";
import { keyHint, SHORTCUTS } from "../../lib/shortcuts";
import { hasPlugin, useMe } from "../../queries/settings";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { choice, group } from "../../ui/menu-items";
import { useRecreateWithAI } from "../composer/write-recreation";
import { useReviewFirst, type ChangeAsk } from "../viewer/change";
import { ABOUT } from "./about";
import { ideaSections, reviewRow } from "./idea-sections";
import { useItemChoices, type useItemJobs } from "./item-jobs";
import type { useSuggestions } from "./suggestions";
import { allows, templateGroups } from "./template-menu";

const COUNTS = [1, 2, 3, 4, 8, 16, 32, MAX_IMAGE_COUNT];

/** Whether Run Again keeps an item's seed, for the session. */
const [sameSeed, setSameSeed] = createSignal(false);

/** The seed Run Again keeps, if it does. */
const keptSeed = (m: StoreMedia) => (sameSeed() ? { seed: m.settings.seed } : {});

/** A run's row whose submenu holds its settings over the models it can run on, one tap away. */
export const runMenu = (
  rerun: ReturnType<typeof useItemJobs>["rerun"],
  m: StoreMedia,
  row: MenuItem,
  run: (model?: string) => void,
  settings: MenuItem[],
): MenuItem => {
  const picked = rerun(m, row, run, true);
  if (picked.disabled) return picked;
  return {
    ...picked,
    onSelect: rerun(m, row, run).onSelect,
    items: [
      ...settings,
      // With no other model to run on, its own is the one row under the settings.
      ...group(
        picked.items ?? [
          {
            label: "Original Model",
            onSelect: () => run(),
          },
        ],
      ),
    ],
  };
};

/** The settings an item recreates with, as its Recreate menu's rows: Count, the item's own joining the quick choices. */
export function useRecreateSettings() {
  const choices = useItemChoices();
  return (m: StoreMedia): MenuItem[] => [
    choice(
      "Count",
      <Icon of={Hash} />,
      [...new Set([...COUNTS, choices.count(m)])]
        .sort((a, b) => a - b)
        .map((n) => ({ label: String(n), value: n })),
      choices.count(m),
      (n) => choices.setCount(m, n),
    ),
  ];
}

/**
 * An item's Recreate menu: Count and Review Prompt; the change templates A–Z and Custom…;
 * the assistant's suggestions and Refresh; then the runs (More Like This, and Run Again with Same
 * Seed, each on any model) and the composer's (Compare, Recreate in Composer, Recreate With AI, Use LoRAs
 * in Composer).
 */
export function useRecreateMenu(ctx: {
  jobs: ReturnType<typeof useItemJobs>;
  suggestions: ReturnType<typeof useSuggestions>;
  templates: () => LibraryTemplate[];
  writing: () => boolean;
  change: (m: StoreMedia, ask: ChangeAsk) => void;
  compare: (m: StoreMedia) => void;
  recreateInComposer: (m: StoreMedia) => void;
  lorasInComposer: (m: StoreMedia) => void;
  /** More Like This's row, where the assistant writes it. */
  moreLikeThis?: (m: StoreMedia) => MenuItem;
  /** Whether R and P are bound where the menu shows, as in the viewer. */
  keys?: boolean;
}) {
  const { again, rerun } = ctx.jobs;
  const me = useMe(),
    recreating = useRecreateSettings(),
    review = useReviewFirst(),
    ai = useRecreateWithAI();
  const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
  return (m: StoreMedia, suggest = true): MenuItem[] => {
    const ideas =
      suggest && ctx.writing()
        ? ctx.suggestions.items("recreate", m)
        : { options: [], refresh: [] };
    const groups = ctx.writing()
      ? templateGroups(
          ctx.templates().filter((t) => allows(t, "recreate")),
          (t) => ctx.change(m, { template: t.id }),
        )
      : [];
    const settings: MenuItem[] = [...recreating(m), ...(ctx.writing() ? [reviewRow(review)] : [])];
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
    const againRow: MenuItem = {
      label: "Run Again",
      description: ABOUT.runAgain,
      icon: icon(Shuffle),
      disabled: !m.prompt,
      hint: ctx.keys ? keyHint(SHORTCUTS.Viewer.again.keys) : undefined,
    };
    const runs: MenuItem[] =
      // A clip records no seed to run again with.
      m.kind === "audio"
        ? [rerun(m, againRow, (model) => again(m, {}, model), true)]
        : [
            ...(ctx.moreLikeThis ? [ctx.moreLikeThis(m)] : []),
            // oxlint-disable-next-line solid/reactivity -- runs from the menu's row
            runMenu(rerun, m, againRow, (model) => again(m, keptSeed(m), model), [
              {
                label: "Same Seed",
                description: ABOUT.sameSeed,
                checked: sameSeed() && !!m.settings.seed,
                toggle: true,
                disabled: !m.settings.seed,
                onSelect: () => setSameSeed((on) => !on),
              },
            ]),
          ];
    const aiItems: MenuItem[] =
      m.kind === "video"
        ? [
            ...(ai.available("image")
              ? [
                  {
                    label: "Recreate Image First",
                    description: "Makes an opening image first.",
                    onSelect: () => ai.run(m, false, undefined, "image"),
                  },
                ]
              : []),
            ...(ai.available("video")
              ? [
                  {
                    label: "Prompt & Start Frame",
                    description: "Starts from its opening frame.",
                    onSelect: () => ai.run(m, true, undefined, "video"),
                  },
                  {
                    label: "Video Prompt Only",
                    description: "Writes a video prompt alone.",
                    onSelect: () => ai.run(m, false, undefined, "video"),
                  },
                ]
              : []),
          ]
        : m.kind === "image" && ai.available("image")
          ? [
              {
                label: "Prompt & Image",
                description: "Describes and references it.",
                onSelect: () => ai.run(m, true, undefined, "image"),
              },
              {
                label: "Prompt Only",
                description: "Writes a prompt from it alone.",
                onSelect: () => ai.run(m, false, undefined, "image"),
              },
            ]
          : [];
    const aiRow: MenuItem[] =
      !m.prompt.trim() && aiItems.length
        ? [
            {
              label: "Recreate With AI",
              icon: icon(WandSparkles),
              items: aiItems,
            },
          ]
        : [];
    const composer: MenuItem[] = [
      ...(hasPlugin(me, "compare") && m.kind === "image"
        ? [
            {
              label: "Compare in Composer",
              description: "Compares it on three seeds.",
              icon: icon(Blend),
              disabled: !m.prompt,
              onSelect: () => ctx.compare(m),
            },
          ]
        : []),
      {
        label: "Recreate in Composer",
        description: ABOUT.toComposer,
        icon: icon(Repeat2),
        hint: ctx.keys ? keyHint(SHORTCUTS.Viewer.composer.keys) : undefined,
        // An uploaded clip has no text or settings to take there.
        disabled: m.kind === "audio" && !m.prompt,
        onSelect: () => ctx.recreateInComposer(m),
      },
      ...(m.settings.loras?.length && me.data?.access.features?.loras !== false
        ? [
            {
              label: "Use LoRAs in Composer",
              icon: icon(Layers),
              onSelect: () => ctx.lorasInComposer(m),
            },
          ]
        : []),
    ];
    // A clip is one a request, spoken or sung as written, so it has no count and no written change.
    if (m.kind === "audio") return [...group(runs), ...group(composer)];
    return [
      ...aiRow,
      ...(aiRow.length ? group(settings) : settings),
      ...(m.prompt ? ideaSections(groups, ideas, custom) : group([custom])),
      ...group(runs),
      ...group(composer),
    ];
  };
}
