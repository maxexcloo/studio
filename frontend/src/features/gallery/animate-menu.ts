import { toast } from "solid-sonner";

import type { StoreMedia } from "../../api/types.gen";
import { useModels } from "../../queries/models";
import type { MenuItem } from "../../ui/menu";
import { askText } from "./dialogs";
import {
  setLength,
  setModifiers,
  setVideoModel,
  useItemChoices,
  type useItemJobs,
} from "./item-jobs";
import { instruction, ready, useStyleChoices } from "./menu-parts";

const MOTIONS = ["Slow Push In", "Drift Across", "Gentle Pull Back", "Orbit Left", "Handheld Walk"];
const MAX_MODIFIERS = 3;

/** An item's Animate menu: length, model, modifiers and motion, with the assistant's themes where it writes. */
export function useAnimateMenu(
  jobs: ReturnType<typeof useItemJobs>,
  compose: (m: StoreMedia) => void,
) {
  const { animateWith, motion, motionPrompt, writing } = jobs;
  const choices = useItemChoices(),
    models = useModels(),
    styles = useStyleChoices();
  const videoModels = () => (ready(models) ?? []).filter((x) => x.capabilities?.kind === "video");
  const lengths = () => {
    const l = videoModels().find((x) => x.id === choices.videoModel())?.capabilities?.length;
    return [3, 5, 8, 10].filter(
      (s) => !l || (s * l.fps >= l.minFrames && s * l.fps <= l.maxFrames),
    );
  };
  const modifiers = (): MenuItem[] => {
    const all = styles("animate", true);
    const ticked = choices.modifiers().filter((id) => all.some((t) => t.id === id));
    return all.map((t, i) => ({
      section: i ? undefined : "Modifiers",
      label: t.name,
      checked: ticked.includes(t.id),
      disabled: !ticked.includes(t.id) && ticked.length >= MAX_MODIFIERS,
      keepOpen: true,
      onSelect: () =>
        setModifiers(ticked.includes(t.id) ? ticked.filter((x) => x !== t.id) : [...ticked, t.id]),
    }));
  };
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
  return (m: StoreMedia): MenuItem[] => [
    ...[0, ...lengths()].map((s, i) => ({
      section: i ? undefined : "Length",
      label: s ? `${s} s` : "Auto",
      checked: choices.length() === s,
      onSelect: () => setLength(s),
    })),
    ...videoModels().map((x, i) => ({
      section: i ? undefined : "Model",
      label: x.name,
      checked: choices.videoModel() === x.id,
      disabled: x.state === "parked",
      onSelect: () => setVideoModel(x.id),
    })),
    ...(writing() ? modifiers() : []),
    ...[
      ...MOTIONS.map((label) => ({ label, run: () => motion(m, label) })),
      ...styles("animate").map((t) => ({
        label: t.name,
        run: () => (writing() ? animateWith(m, { theme: t.id }) : motion(m, instruction(t))),
      })),
    ].map((x, i) => ({ section: i ? undefined : "Motion", label: x.label, onSelect: x.run })),
    {
      divider: true,
      label: "Custom…",
      onSelect: () =>
        askText({
          title: "Animate",
          label: "Motion",
          action: "Animate",
          placeholder: "The camera rises over the treeline",
          long: true,
          run: (t) => motion(m, t),
        }),
    },
    ...(writing() ? [{ label: "Review Motion Prompt…", onSelect: () => review(m) }] : []),
    { label: "Animate in Composer", onSelect: () => compose(m) },
  ];
}
