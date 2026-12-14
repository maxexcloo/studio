import {
  Blend,
  Bookmark,
  Hash,
  PenLine,
  Repeat,
  Repeat2,
  Route,
  ScanText,
  Shuffle,
  WandSparkles,
} from "lucide";

import { MAX_IMAGE_COUNT, type LibraryStyle, type StoreMedia } from "../../api/types.gen";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { useRecreateWithAI } from "../composer/write-recreation";
import { useReviewFirst, type ChangeAsk } from "../viewer/change";
import { askText } from "./dialogs";
import { useItemChoices, type useItemJobs } from "./item-jobs";
import { allows, byLabel, choice, group, ready, templateGroups } from "./menu-parts";
import type { useSuggestions } from "./suggestions";

const COUNTS = [1, 2, 3, 4, 8, 16, 32, MAX_IMAGE_COUNT];

/**
 * An item's Recreate menu: Count and Review Prompt, the change templates and the assistant's
 * suggestions A–Z, Ask for a Change…, then the runs (Recreate On, Run Again, Same Seed, Save as
 * Preset) and the composer's (Compare, Recreate in Composer, Recreate with AI).
 */
export function useRecreateMenu(ctx: {
  jobs: ReturnType<typeof useItemJobs>;
  suggestions: ReturnType<typeof useSuggestions>;
  templates: () => LibraryStyle[];
  writing: () => boolean;
  change: (m: StoreMedia, ask: ChangeAsk) => void;
  compare: (m: StoreMedia) => void;
  recreateInComposer: (m: StoreMedia) => void;
  savePreset: (m: StoreMedia, name: string) => void;
}) {
  const { again } = ctx.jobs;
  const me = useMe(),
    choices = useItemChoices(),
    models = useModels(),
    review = useReviewFirst(),
    ai = useRecreateWithAI();
  const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
  const sameKind = (m: StoreMedia) =>
    (ready(models) ?? []).filter(
      (x) => x.capabilities?.kind === m.kind && x.id !== m.model && x.state !== "parked",
    );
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
    const settings: MenuItem[] = [
      // A count set in Settings joins the quick choices.
      choice(
        "Count",
        icon(Hash),
        [...new Set([...COUNTS, choices.count()])]
          .sort((a, b) => a - b)
          .map((n) => ({ label: String(n), value: n })),
        choices.count(),
        choices.setCount,
      ),
      ...(ctx.writing()
        ? [
            {
              label: "Review Prompt",
              icon: icon(ScanText),
              checked: review.first(),
              keepOpen: true,
              onSelect: review.toggle,
            },
          ]
        : []),
    ];
    const custom: MenuItem[] = [
      {
        label: "Ask for a Change…",
        icon: icon(PenLine),
        disabled: !m.prompt,
        onSelect: () =>
          askText({
            title: "Ask for a Change",
            label: "Change",
            action: "Recreate",
            placeholder: "Make it night, keep the framing",
            long: true,
            run: (change) => ctx.change(m, { change }),
          }),
      },
      ...(m.prompt ? ideas.refresh : []),
    ];
    const runs: MenuItem[] = [
      ...(sameKind(m).length
        ? [
            {
              label: "Recreate On",
              icon: icon(Route),
              disabled: !m.prompt,
              items: byLabel(sameKind(m)).map((x) => ({
                label: x.name,
                onSelect: () => again(m, {}, x.id),
              })),
            },
          ]
        : []),
      {
        label: "Run Again",
        icon: icon(Shuffle),
        disabled: !m.prompt,
        hint: "R",
        onSelect: () => again(m),
      },
      {
        label: "Run Again, Same Seed",
        icon: icon(Repeat),
        disabled: !m.prompt || !m.settings.seed,
        onSelect: () => again(m, { seed: m.settings.seed }),
      },
      {
        label: "Save as Preset…",
        icon: icon(Bookmark),
        disabled: !m.prompt,
        onSelect: () =>
          askText({
            title: "Save as Preset",
            label: "Name",
            action: "Save",
            initial: m.title,
            run: (name) => ctx.savePreset(m, name),
          }),
      },
    ];
    const composer: MenuItem[] = [
      ...(hasPlugin(me, "compare")
        ? [
            {
              label: "Compare in Composer",
              icon: icon(Blend),
              disabled: !m.prompt,
              onSelect: () => ctx.compare(m),
            },
          ]
        : []),
      {
        label: "Recreate in Composer",
        icon: icon(Repeat2),
        hint: "P",
        onSelect: () => ctx.recreateInComposer(m),
      },
      ...(m.kind === "image" && !m.prompt.trim() && hasPlugin(me, "chat") && ai.available()
        ? [
            {
              label: "Recreate with AI",
              icon: icon(WandSparkles),
              items: [
                { label: "Prompt Only", onSelect: () => ai.run(m, false) },
                { label: "Prompt & Image", onSelect: () => ai.run(m, true) },
              ],
            },
          ]
        : []),
    ];
    return [
      ...settings,
      ...group(m.prompt ? byLabel([...groups, ...ideas.options]) : []),
      ...group(custom),
      ...group(runs),
      ...group(composer),
    ];
  };
}
