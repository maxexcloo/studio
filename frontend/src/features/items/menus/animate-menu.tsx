import { Clapperboard, FileCog, PenLine, SlidersHorizontal, Timer } from "lucide";

import type { AssistantAnimateInputInput, StoreMedia } from "../../../api/types.gen";
import { useItemChoices } from "../../../app/items/item-choices";
import { useReviewFirst } from "../../../app/items/review-first";
import { joining, suits, templateGroups, toggled } from "../../../app/library/template-menu";
import { ready } from "../../../queries/client/client";
import { useTemplates } from "../../../queries/library/library";
import { offered, useMediaModels } from "../../../queries/models/models";
import { askText } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import {
  type Batch,
  byHeading,
  byLabel,
  choice,
  menuSection,
  shared,
} from "../../../ui/menus/menu-items";
import { lengths } from "../../models/profile";
import { reviewPrompt } from "../dialogs/review-prompt";
import { type useItemJobs } from "../runs/item-jobs";
import type { useSuggestions } from "../runs/suggestions";
import { ideaSections, reviewRow } from "./idea-sections";

const MAX_MODIFIERS = 3;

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
    const classes = choices.classes
      .rows("video")
      .filter((c) => video.some((x) => x.id === c.comesTo));
    const longer = seconds.find((s) => s > whole);
    const model = (items: StoreMedia[]) =>
      choice(
        "Model",
        <Icon of={FileCog} />,
        [
          ...classes.map((x) => ({ label: x.name, value: x.id })),
          ...byHeading(video, (x) => ({ label: x.name, value: x.id })),
        ],
        choices.modelRow(items, "animate", classes),
        (id) => id && choices.setModel(items, "animate", id),
      );
    const length = choice(
      "Length",
      <Icon of={Timer} />,
      [0, ...seconds].map((s) => ({
        section: s && s === longer ? "Longer, Made in Parts" : undefined,
        label: s ? `${s} s` : "Default",
        value: s,
      })),
      choices.length(),
      choices.setLength,
    );
    return [
      shared(length),
      ...(video.length > 1 ? [{ ...model([m]), several: ({ items }: Batch) => model(items) }] : []),
    ];
  };
  return { settings, videoModels };
}

/**
 * How the assistant animates an item: at once, or, with Check Prompt on, from the motion prompt it
 * writes in the Check Prompt dialog. Without the assistant a motion runs as written.
 */
export function useAnimateRun(jobs: ReturnType<typeof useItemJobs>) {
  const { animatePrompt, animateWith, motion, motionPrompt, writing } = jobs;
  const review = useReviewFirst();
  const { settings, videoModels } = useAnimateSettings();
  const run = (m: StoreMedia, extra: Partial<AssistantAnimateInputInput>) =>
    review.first()
      ? reviewPrompt({
          kind: "video",
          write: () => motionPrompt(m, extra),
          run: async (prompts) => {
            for (const { prompt, history } of prompts) await animatePrompt(m, prompt, history);
          },
          settings: () => settings(m),
        })
      : void animateWith([m], extra);
  /** Runs on every item of a batch, the assistant writing their motion in one request. */
  const runAll = (batch: Batch, extra: Partial<AssistantAnimateInputInput>, local: string) => {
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
 * An item's Animate menu, Extend on a clip, which it continues: Length, LoRAs, Model, Modifiers and
 * Check Prompt; the Library's templates and Custom…; the assistant's motion ideas; then Animate (or
 * Extend) in Composer.
 * Without the assistant a template animates with its own video direction.
 */
export function useAnimateMenu(
  jobs: ReturnType<typeof useItemJobs>,
  animating: ReturnType<typeof useAnimateRun>,
  suggestions: ReturnType<typeof useSuggestions>,
  compose: (m: StoreMedia) => void,
  loras: (m: StoreMedia) => MenuItem[],
) {
  const { writing } = jobs;
  const choices = useItemChoices(),
    styles = useTemplates("animate", () => choices.modifiers());
  const all = () => ready(styles) ?? [];
  // The modifiers the item's video model can carry out; one ticked for another model stays saved.
  const modifiers = (m: StoreMedia): MenuItem[] => {
    const caps = animating.videoModels(m).find((x) => x.id === choices.videoModel(m))?.caps;
    const known = all().filter((t) => t.modifier);
    const offered = known.filter((t) => suits(t, caps));
    const saved = choices.modifiers().filter((id) => known.some((t) => t.id === id));
    const ticked = saved.filter((id) => offered.some((t) => t.id === id));
    const others = saved.filter((id) => !ticked.includes(id));
    return offered.length
      ? [
          shared({
            label: "Modifiers",
            icon: <Icon of={SlidersHorizontal} />,
            hint: ticked.length ? String(ticked.length) : undefined,
            items: byLabel(offered).map((t) => ({
              label: t.name,
              checked: ticked.includes(t.id),
              disabled: toggled(ticked, t, known).length > MAX_MODIFIERS,
              toggle: true,
              onSelect: () =>
                choices.setModifiers(
                  [...joining(others, t, known), ...toggled(ticked, t, known)].slice(
                    -MAX_MODIFIERS,
                  ),
                ),
            })),
          }),
        ]
      : [];
  };
  // Without the assistant only templates with a video direction can run.
  const themes = () => all().filter((t) => !t.modifier && (writing() || t.video));
  const menu = (m: StoreMedia): MenuItem[] => {
    const ideas =
      m.kind === "image" ? suggestions.items("motion", m) : { options: [], refresh: [] };
    return [
      ...menuSection([
        ...animating.settings(m),
        ...loras(m),
        ...(writing() ? [...modifiers(m), reviewRow(animating.review)] : []),
      ]),
      ...ideaSections(
        templateGroups(themes(), (t) => ({
          onSelect: () =>
            writing() ? animating.run(m, { theme: t.id }) : animating.motion(m, t.video!),
          several: (batch) => ({
            onSelect: () => animating.runAll(batch, { theme: t.id }, t.video!),
          }),
        })),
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
