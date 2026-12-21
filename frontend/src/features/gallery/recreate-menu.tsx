import {
  Blend,
  Hash,
  PenLine,
  Repeat,
  Repeat2,
  Route,
  ScanText,
  Shuffle,
  WandSparkles,
} from "lucide";

import { MAX_IMAGE_COUNT, type LibraryTemplate, type StoreMedia } from "../../api/types.gen";
import { keyHint } from "../../lib/shortcuts";
import { useMediaModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byFamily, choice, group } from "../../ui/menu-items";
import { useRecreateWithAI } from "../composer/write-recreation";
import { useReviewFirst, type ChangeAsk } from "../viewer/change";
import { ideaSections } from "./idea-sections";
import { useItemChoices, type useItemJobs } from "./item-jobs";
import type { useSuggestions } from "./suggestions";
import { allows, templateGroups } from "./template-menu";

const COUNTS = [1, 2, 3, 4, 8, 16, 32, MAX_IMAGE_COUNT];

/**
 * An item's Recreate menu: Count and Review Prompt; the change templates A–Z and Custom…;
 * the assistant's suggestions and Refresh; then the runs (Recreate On, Run Again and Same
 * Seed) and the composer's (Compare, Recreate in Composer, Recreate with AI).
 */
export function useRecreateMenu(ctx: {
  jobs: ReturnType<typeof useItemJobs>;
  suggestions: ReturnType<typeof useSuggestions>;
  templates: () => LibraryTemplate[];
  writing: () => boolean;
  change: (m: StoreMedia, ask: ChangeAsk) => void;
  compare: (m: StoreMedia) => void;
  recreateInComposer: (m: StoreMedia) => void;
  /** Whether R and P are bound where the menu shows, as in the viewer. */
  keys?: boolean;
}) {
  const { again, rerun } = ctx.jobs;
  const me = useMe(),
    choices = useItemChoices(),
    models = useMediaModels(),
    review = useReviewFirst(),
    ai = useRecreateWithAI();
  const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
  const sameKind = (m: StoreMedia) =>
    models.loaded(m.kind === "video" ? "video" : "image").filter((x) => x.id !== m.model);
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
              toggle: true,
              onSelect: review.toggle,
            },
          ]
        : []),
    ];
    const custom: MenuItem = {
      label: "Custom…",
      icon: icon(PenLine),
      disabled: !m.prompt,
      onSelect: () =>
        askText({
          title: "Custom",
          label: "Change",
          action: "Recreate",
          placeholder: "Make it night, keep the framing",
          long: true,
          run: (change) => ctx.change(m, { change }),
        }),
    };
    const runs: MenuItem[] = [
      ...(sameKind(m).length
        ? [
            {
              label: "Recreate On",
              icon: icon(Route),
              disabled: !m.prompt,
              items: byFamily(sameKind(m), (x) => ({
                label: x.name,
                onSelect: () => again(m, {}, x.id),
              })),
            },
          ]
        : []),
      rerun(
        m,
        {
          label: "Run Again",
          icon: icon(Shuffle),
          disabled: !m.prompt,
          hint: ctx.keys ? keyHint("r") : undefined,
        },
        (model) => again(m, {}, model),
      ),
      rerun(
        m,
        {
          label: "Run Again, Same Seed",
          icon: icon(Repeat),
          disabled: !m.prompt || !m.settings.seed,
        },
        (model) => again(m, { seed: m.settings.seed }, model),
      ),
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
        hint: ctx.keys ? keyHint("p") : undefined,
        onSelect: () => ctx.recreateInComposer(m),
      },
      ...(m.kind === "image" && !m.prompt.trim() && hasPlugin(me, "chat") && ai.available()
        ? [
            {
              label: "Recreate with AI",
              icon: icon(WandSparkles),
              items: [
                { label: "Prompt & Image", onSelect: () => ai.run(m, true) },
                { label: "Prompt Only", onSelect: () => ai.run(m, false) },
              ],
            },
          ]
        : []),
    ];
    return [
      ...settings,
      ...(m.prompt ? ideaSections(groups, ideas, custom) : group([custom])),
      ...group(runs),
      ...group(composer),
    ];
  };
}
