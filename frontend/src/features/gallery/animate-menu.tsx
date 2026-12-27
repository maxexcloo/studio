import { Clapperboard, FileCog, PenLine, SlidersHorizontal, Timer } from "lucide";

import type { ChatAnimateInputInput, StoreMedia } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { useTemplates } from "../../queries/composer";
import { offered, useMediaModels } from "../../queries/models";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byFamily, byLabel, choice } from "../../ui/menu-items";
import { lengths } from "../composer/profile";
import { useReviewFirst } from "../viewer/change";
import { ideaSections, reviewRow } from "./idea-sections";
import { useItemChoices, type useItemJobs } from "./item-jobs";
import { reviewPrompt } from "./review-prompt";
import type { useSuggestions } from "./suggestions";
import { templateGroups } from "./template-menu";

const MAX_MODIFIERS = 3;

/** The selected items an Animate menu runs on together, and what to keep selected after. */
export type Batch = { items: StoreMedia[]; done: (failed: number[]) => void };

/** The settings an item animates with, as its Animate menu's rows: Length, and Model where there are several. */
function useAnimateSettings() {
  const choices = useItemChoices(),
    models = useMediaModels();
  // The video models, Radiance's and the cloud's, that animate the kind: an image as a start frame
  // or reference, a video on any.
  const videoModels = (m: StoreMedia) =>
    offered(models.loaded("video"), choices.videoModel(m)).filter(
      (x) => m.kind === "video" || x.caps.startFrame || !!x.caps.videoReferences,
    );
  const settings = (m: StoreMedia): MenuItem[] => {
    const video = videoModels(m);
    const caps = video.find((x) => x.id === choices.videoModel(m))?.caps;
    const { choices: seconds, whole } = lengths(caps ?? { kind: "video" });
    const longer = seconds.find((s) => s > whole);
    return [
      choice(
        "Length",
        <Icon of={Timer} />,
        [0, ...seconds].map((s) => ({
          section: s && s === longer ? "Longer, Made in Parts" : undefined,
          label: s ? `${s} s` : "Default",
          value: s,
        })),
        choices.length(),
        choices.setLength,
      ),
      ...(video.length > 1
        ? [
            choice(
              "Model",
              <Icon of={FileCog} />,
              [
                { label: choices.videoUnset(m), value: "" },
                ...byFamily(video, (x) => ({ label: x.name, value: x.id })),
              ],
              choices.videoChoice(),
              choices.setVideoModel,
            ),
          ]
        : []),
    ];
  };
  return { settings, videoModels };
}

/**
 * How the assistant animates an item: at once, or, with Review Prompt on, from the motion prompt it
 * writes in the Review Prompt dialog. Without the assistant a motion runs as written.
 */
export function useAnimateRun(jobs: ReturnType<typeof useItemJobs>) {
  const { animatePrompt, animateWith, motion, motionPrompt, writing } = jobs;
  const review = useReviewFirst();
  const { settings, videoModels } = useAnimateSettings();
  const run = (m: StoreMedia, extra: Partial<ChatAnimateInputInput>) =>
    review.first()
      ? reviewPrompt({
          kind: "video",
          write: () => motionPrompt(m, extra),
          run: async (result) => {
            const list = Array.isArray(result) ? result : [result];
            for (const prompt of list) await animatePrompt(m, prompt);
          },
          settings: () => settings(m),
        })
      : void animateWith([m], extra);
  /** Runs on every item of a batch, the assistant writing their motion in one request. */
  const runAll = (batch: Batch, extra: Partial<ChatAnimateInputInput>, local: string) => {
    if (writing()) return void animateWith(batch.items, extra).then(batch.done);
    batch.items.forEach((m) => void motion(m, local));
    batch.done([]);
  };
  return {
    run,
    runAll,
    review,
    settings,
    videoModels,
    motion: (m: StoreMedia, text: string) =>
      writing() ? run(m, { instruction: text, theme: "custom" }) : void motion(m, text),
  };
}

/**
 * An item's Animate menu, Extend on a clip, which it continues: Length, Model, Modifiers and Review
 * Prompt; the Library's templates and Custom…; the assistant's motion ideas; then Animate (or
 * Extend) in Composer.
 * Without the assistant a template animates with its own video direction.
 */
export function useAnimateMenu(
  jobs: ReturnType<typeof useItemJobs>,
  animating: ReturnType<typeof useAnimateRun>,
  suggestions: ReturnType<typeof useSuggestions>,
  compose: (m: StoreMedia) => void,
) {
  const { writing } = jobs;
  const choices = useItemChoices(),
    styles = useTemplates("animate", () => choices.modifiers());
  const all = () => ready(styles) ?? [];
  const modifiers = (): MenuItem[] => {
    const offered = all().filter((t) => t.modifier);
    const ticked = choices.modifiers().filter((id) => offered.some((t) => t.id === id));
    return offered.length
      ? [
          {
            label: "Modifiers",
            icon: <Icon of={SlidersHorizontal} />,
            hint: ticked.length ? String(ticked.length) : undefined,
            items: byLabel(offered).map((t) => ({
              label: t.name,
              checked: ticked.includes(t.id),
              disabled: !ticked.includes(t.id) && ticked.length >= MAX_MODIFIERS,
              toggle: true,
              onSelect: () =>
                choices.setModifiers(
                  ticked.includes(t.id) ? ticked.filter((x) => x !== t.id) : [...ticked, t.id],
                ),
            })),
          },
        ]
      : [];
  };
  // Without the assistant only templates with a video direction can run.
  const themes = () => all().filter((t) => !t.modifier && (writing() || t.video));
  const menu = (m: StoreMedia, suggest = true, batch?: Batch): MenuItem[] => {
    const ideas =
      suggest && m.kind === "image" ? suggestions.items("motion", m) : { options: [], refresh: [] };
    return [
      ...animating.settings(m),
      ...(writing() ? [...modifiers(), reviewRow(animating.review)] : []),
      ...ideaSections(
        templateGroups(themes(), (t) =>
          batch
            ? animating.runAll(batch, { theme: t.id }, t.video!)
            : writing()
              ? animating.run(m, { theme: t.id })
              : animating.motion(m, t.video!),
        ),
        ideas,
        {
          label: "Custom…",
          description:
            m.kind === "video" ? "Continues it as you describe." : "Animates motion you describe.",
          icon: <Icon of={PenLine} />,
          onSelect: () =>
            askText({
              title: "Custom Motion",
              label: "Motion",
              action: m.kind === "video" ? "Extend" : "Animate",
              placeholder:
                "What should happen, like “she sets the cup down and walks to the window”",
              long: true,
              enter: true,
              run: (t) => animating.motion(m, t),
            }),
        },
      ),
      {
        divider: true,
        label: m.kind === "video" ? "Extend in Composer" : "Animate in Composer",
        description: m.kind === "video" ? undefined : "Uses it as the first frame.",
        icon: <Icon of={Clapperboard} />,
        disabled: !animating.videoModels(m).length,
        onSelect: () => compose(m),
      },
    ];
  };
  const canCompose = (m: StoreMedia) => animating.videoModels(m).length > 0;
  const inComposer = (m: StoreMedia) => void (canCompose(m) && compose(m));
  // The assistant finds each item's motion in its picture, which needs no template chosen.
  const canRunAll = (m: StoreMedia) => writing() && canCompose(m);
  const runAll = (batch: Batch) => animating.runAll(batch, {}, "");
  return Object.assign(menu, { canCompose, inComposer, canRunAll, runAll });
}
