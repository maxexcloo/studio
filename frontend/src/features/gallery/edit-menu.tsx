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
import { ready } from "../../queries/client";
import { useSaveFrame, useVideoEdit } from "../../queries/edits";
import { modelName, useMediaModels, useModels } from "../../queries/models";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byFamily, choice } from "../../ui/menu-items";
import { toast } from "../../ui/toast";
import type { ChangeAsk } from "../viewer/change";
import { ideaSections } from "./idea-sections";
import { noop, useItemChoices, type Options } from "./item-jobs";
import type { useSuggestions } from "./suggestions";
import { allows, templateGroups } from "./template-menu";

const VIDEO_EDITS = [
  ["Back & Forth", "loop", ArrowLeftRight],
  ["Reverse", "reverse", Rewind],
  ["Slow Motion", "slow", Snail],
  ["Smooth Motion", "smooth", Waves],
] as const;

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
    models = useModels(),
    media = useMediaModels(),
    videoEdit = useVideoEdit(),
    saveFrame = useSaveFrame();
  const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
  const reference = (m: StoreMedia): MenuItem => ({
    label: "Reference in Composer",
    icon: icon(ImagePlus),
    onSelect: () => ctx.referenceInComposer(m),
  });
  const video = (m: StoreMedia): MenuItem[] => [
    ...VIDEO_EDITS.map(([label, id, of]) => ({
      label,
      icon: icon(of),
      onSelect: () =>
        videoEdit.mutate({ id: m.id, edit: id }).then(() => toast("Saved as New Version"), noop),
    })),
    { ...reference(m), divider: true },
    {
      label: "Save Frame as Image",
      icon: icon(ImageDown),
      // Outside the viewer no frame is showing, so the clip's last one is saved.
      onSelect: () =>
        saveFrame
          .mutate({ id: m.id, at: ctx.options.frameAt?.() ?? Math.max(0, m.duration - 0.01) })
          .then(() => toast("Saved as Image"), noop),
    },
  ];
  return (m: StoreMedia, suggest = true): MenuItem[] => {
    if (m.kind === "video") return video(m);
    const editors = media.loaded("image").filter((x) => x.caps.edit);
    // Paint Mask stays on the Edit model where it takes a mask, else the first ready one that does.
    const inpainters = editors.filter((x) => x.caps.inpaint);
    const masker = inpainters.find((x) => x.id === choices.editModel()) ?? firstReady(inpainters);
    const ideas =
      suggest && ctx.writing() ? ctx.suggestions.items("edit", m) : { options: [], refresh: [] };
    const groups = ctx.writing()
      ? templateGroups(
          ctx.templates().filter((t) => allows(t, "edit")),
          (t) => ctx.change(m, { template: t.id }),
        )
      : [];
    return [
      ...(editors.length > 1
        ? [
            choice(
              "Model",
              icon(FileCog),
              byFamily(
                editors.map((x) => ({ ...x, name: x.name || modelName(ready(models), x.id) })),
                (x) => ({ label: x.name, value: x.id }),
              ),
              choices.editModel(),
              (id) => id && choices.setEditModel(id),
            ),
          ]
        : []),
      ...ideaSections(groups, ideas, {
        label: "Custom…",
        icon: icon(PenLine),
        onSelect: () =>
          askText({
            title: "Custom",
            label: "Change",
            action: "Edit",
            placeholder: "Make it night, keep the framing",
            long: true,
            run: (change) => ctx.change(m, { change }),
          }),
      }),
      {
        divider: true,
        label: "Edit in Composer",
        icon: icon(Pencil),
        disabled: !editors.length,
        onSelect: () => ctx.editInComposer(m),
      },
      ...(masker
        ? [
            {
              label: "Paint Mask…",
              icon: icon(SquareDashed),
              onSelect: () => ctx.maskInComposer(m, masker.id),
            },
          ]
        : []),
      reference(m),
    ];
  };
}
