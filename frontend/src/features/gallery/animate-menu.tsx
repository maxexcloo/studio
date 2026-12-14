import { Clapperboard, FileCog, PenLine, ScanText, SlidersHorizontal, Timer } from "lucide";
import { toast } from "solid-sonner";

import type { StoreMedia } from "../../api/types.gen";
import { useStyles } from "../../queries/composer";
import { useModels } from "../../queries/models";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { lengths } from "../composer/profile";
import { askText } from "./dialogs";
import { useItemChoices, type useItemJobs } from "./item-jobs";
import { choice, group, ready, templateGroups } from "./menu-parts";
import type { useSuggestions } from "./suggestions";

const MAX_MODIFIERS = 3;

/**
 * An item's Animate menu: Length, Model and Modifiers, the Library's themes and the assistant's
 * motion ideas, Custom… and Review Motion Prompt…, then Animate in Composer. Without the assistant a
 * theme animates with its own video direction.
 */
export function useAnimateMenu(
  jobs: ReturnType<typeof useItemJobs>,
  suggestions: ReturnType<typeof useSuggestions>,
  compose: (m: StoreMedia) => void,
) {
  const { animateWith, motion, motionPrompt, writing } = jobs;
  const choices = useItemChoices(),
    models = useModels(),
    styles = useStyles("animate");
  // The video models that animate the kind: an image as a start frame or reference, a video on any.
  const videoModels = (m: StoreMedia) =>
    (ready(models) ?? []).filter(
      (x) =>
        x.capabilities?.kind === "video" &&
        (m.kind === "video" || x.capabilities.startFrame || !!x.capabilities.videoReferences),
    );
  const all = () => ready(styles) ?? [];
  const modifiers = (): MenuItem[] => {
    const offered = all().filter((t) => t.modifier);
    const ticked = choices.modifiers().filter((id) => offered.some((t) => t.id === id));
    return offered.length
      ? [
          {
            label: "Modifiers",
            icon: <Icon of={SlidersHorizontal} />,
            items: offered.map((t) => ({
              label: t.name,
              checked: ticked.includes(t.id),
              disabled: !ticked.includes(t.id) && ticked.length >= MAX_MODIFIERS,
              keepOpen: true,
              onSelect: () =>
                choices.setModifiers(
                  ticked.includes(t.id) ? ticked.filter((x) => x !== t.id) : [...ticked, t.id],
                ),
            })),
          },
        ]
      : [];
  };
  // Without the assistant only themes with a video direction can run.
  const themes = () => all().filter((t) => !t.modifier && (writing() || t.video));
  const review = (m: StoreMedia) =>
    void motionPrompt(m).then((d) => {
      if (d?.error) return void toast.error(d.error);
      askText({
        title: "Motion Prompt",
        label: "Motion Prompt",
        action: "Animate",
        initial: d?.prompt ?? "",
        long: true,
        run: (prompt) => void animateWith(m, { prompt }),
      });
    });
  return (m: StoreMedia, suggest = true): MenuItem[] => {
    const video = videoModels(m);
    const caps = video.find((x) => x.id === choices.videoModel())?.capabilities;
    const ideas =
      suggest && m.kind === "image" ? suggestions.items("motion", m) : { options: [], refresh: [] };
    return [
      choice(
        "Length",
        <Icon of={Timer} />,
        [0, ...(caps ? lengths(caps).choices : [])].map((s) => ({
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
              video.map((x) => ({ label: x.name, value: x.id, disabled: x.state === "parked" })),
              choices.videoModel(),
              (id) => id && choices.setVideoModel(id),
            ),
          ]
        : []),
      ...(writing() ? modifiers() : []),
      ...group([
        ...templateGroups(themes(), (t) =>
          writing() ? void animateWith(m, { theme: t.id }) : motion(m, t.video!),
        ),
        ...ideas.options,
      ]),
      {
        divider: true,
        label: "Custom…",
        icon: <Icon of={PenLine} />,
        onSelect: () =>
          askText({
            title: "Custom Motion",
            label: "Motion",
            action: "Animate",
            placeholder: "What should happen, like “she turns and smiles”",
            long: true,
            run: (t) => motion(m, t),
          }),
      },
      ...(writing()
        ? [
            {
              label: "Review Motion Prompt…",
              icon: <Icon of={ScanText} />,
              onSelect: () => review(m),
            },
          ]
        : []),
      ...ideas.refresh,
      {
        divider: true,
        label: "Animate in Composer",
        icon: <Icon of={Clapperboard} />,
        disabled: !video.length,
        onSelect: () => compose(m),
      },
    ];
  };
}
