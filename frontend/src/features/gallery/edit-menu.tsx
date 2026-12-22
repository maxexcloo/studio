import {
  ArrowLeftRight,
  FileCog,
  ImageDown,
  ImagePlus,
  PenLine,
  Pencil,
  Rewind,
  Snail,
  SquareDashed,
  Waves,
} from "lucide";

import type { LibraryTemplate, StoreMedia } from "../../api/types.gen";
import { firstReady } from "../../data/models";
import { keyHint } from "../../lib/shortcuts";
import { ready } from "../../queries/client";
import { useSaveFrame, useVideoEdit } from "../../queries/edits";
import { modelName, useMediaModels, useModels } from "../../queries/models";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byFamily, choice } from "../../ui/menu-items";
import type { ChangeAsk } from "../viewer/change";
import { ideaSections } from "./idea-sections";
import { noop, useItemChoices, type Options } from "./item-jobs";
import type { useSuggestions } from "./suggestions";
import { allows, templateGroups } from "./template-menu";

const VIDEO_EDITS = [
  ["Back & Forth", "loop", ArrowLeftRight, "Plays forwards then backwards, so it loops cleanly."],
  ["Reverse", "reverse", Rewind, "Plays the clip backwards."],
  ["Slow Motion", "slow", Snail, "Plays at half speed, with frames added between."],
  ["Smooth Motion", "smooth", Waves, "Doubles the frame rate, up to 60 a second."],
] as const;

/** The settings an image is edited with, as its Edit menu's rows: Model, where there are several. */
export function useEditSettings() {
  const choices = useItemChoices(),
    models = useModels(),
    media = useMediaModels();
  return (): MenuItem[] => {
    const editors = media.loaded("image").filter((x) => x.caps.edit);
    const rows =
      editors.length > 1
        ? [
            choice(
              "Model",
              <Icon of={FileCog} />,
              [
                { label: choices.editUnset(), value: "" },
                ...byFamily(
                  editors.map((x) => ({ ...x, name: x.name || modelName(ready(models), x.id) })),
                  (x) => ({ label: x.name, value: x.id }),
                ),
              ],
              choices.editChoice(),
              choices.setEditModel,
            ),
          ]
        : [];
    return rows;
  };
}

/**
 * An item's Edit menu. An image: Model; the change templates A–Z and Custom…; the assistant's
 * suggestions and Refresh; then the composer. A video: new versions of
 * it, then its frame.
 */
export function useEditMenu(ctx: {
  options: Options;
  suggestions: ReturnType<typeof useSuggestions>;
  templates: () => LibraryTemplate[];
  writing: () => boolean;
  change: (m: StoreMedia, ask: ChangeAsk) => void;
  editInComposer: (m: StoreMedia) => void;
  /** Opens the composer's mask editor on the item, on `model`, which takes a mask. */
  maskInComposer: (m: StoreMedia, model: string) => void;
  referenceInComposer: (m: StoreMedia) => void;
}) {
  const choices = useItemChoices(),
    settings = useEditSettings(),
    media = useMediaModels(),
    videoEdit = useVideoEdit(),
    saveFrame = useSaveFrame();
  const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
  const reference = (m: StoreMedia): MenuItem => ({
    label: "Reference in Composer",
    description: "Adds it to your draft as a reference.",
    icon: icon(ImagePlus),
    onSelect: () => ctx.referenceInComposer(m),
  });
  const video = (m: StoreMedia): MenuItem[] => [
    ...VIDEO_EDITS.map(([label, id, of, description]) => ({
      label,
      description,
      icon: icon(of),
      onSelect: () => videoEdit.mutate({ id: m.id, edit: id }).catch(noop),
    })),
    { ...reference(m), divider: true },
    {
      label: "Save Frame as Image",
      description: "Saves the frame showing as a new image.",
      icon: icon(ImageDown),
      // Outside the viewer no frame is showing, so the clip's last one is saved.
      onSelect: () =>
        saveFrame
          .mutate({ id: m.id, at: ctx.options.frameAt?.() ?? Math.max(0, m.duration - 0.01) })
          .catch(noop),
    },
  ];
  const editable = () => media.loaded("image").filter((x) => x.caps.edit);
  const menu = (m: StoreMedia, suggest = true): MenuItem[] => {
    if (m.kind === "video") return video(m);
    const editors = editable();
    // Paint Mask stays on the Edit model where it takes a mask, else the first ready one that does.
    const inpainters = editors.filter((x) => x.caps.inpaint);
    const masker = inpainters.find((x) => x.id === choices.editModel(m)) ?? firstReady(inpainters);
    const ideas =
      suggest && ctx.writing() ? ctx.suggestions.items("edit", m) : { options: [], refresh: [] };
    const groups = ctx.writing()
      ? templateGroups(
          ctx.templates().filter((t) => allows(t, "edit")),
          (t) => ctx.change(m, { template: t.id }),
        )
      : [];
    return [
      ...settings(),
      ...ideaSections(groups, ideas, {
        label: "Custom…",
        description: "Describe a change; the edit model makes it.",
        icon: icon(PenLine),
        onSelect: () =>
          askText({
            title: "Custom",
            label: "Change",
            action: "Edit",
            placeholder: "Make it night, keep the framing",
            long: true,
            enter: true,
            run: (change) => ctx.change(m, { change }),
          }),
      }),
      {
        divider: true,
        label: "Edit in Composer",
        description: "Opens it in the composer as the picture to edit.",
        icon: icon(Pencil),
        disabled: !editors.length,
        hint: ctx.options.keys === "viewer" ? keyHint("e") : undefined,
        onSelect: () => ctx.editInComposer(m),
      },
      ...(masker
        ? [
            {
              label: "Paint Mask…",
              description: "Paint the area to change; the rest stays as it is.",
              icon: icon(SquareDashed),
              onSelect: () => ctx.maskInComposer(m, masker.id),
            },
          ]
        : []),
      reference(m),
    ];
  };
  /** Edit in Composer, as its row runs it: nothing while no model edits. */
  const inComposer = (m: StoreMedia) => void (editable().length && ctx.editInComposer(m));
  return Object.assign(menu, { inComposer });
}
