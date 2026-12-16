import {
  ArrowLeftRight,
  FileCog,
  ImageDown,
  ImagePlus,
  PenLine,
  Pencil,
  Rewind,
  Snail,
  UserPlus,
  Waves,
} from "lucide";

import type { LibraryTemplate, StoreMedia } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { useSaveFrame, useVideoEdit } from "../../queries/edits";
import { modelName, useMediaModels, useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import type { ChangeAsk } from "../viewer/change";
import { askText } from "./dialogs";
import { noop, useItemChoices, type Options } from "./item-jobs";
import { allows, byLabel, choice, ideaSections, templateGroups } from "./menu-parts";
import { openSavePerson } from "./save-person";
import type { useSuggestions } from "./suggestions";

const VIDEO_EDITS = [
  ["Back & Forth", "loop", ArrowLeftRight],
  ["Reverse", "reverse", Rewind],
  ["Slow Motion", "slow", Snail],
  ["Smooth Motion", "smooth", Waves],
] as const;

/**
 * An item's Edit menu. An image: Model; the change templates and the assistant's suggestions A–Z,
 * then Refresh and Ask for a Change…; then the composer and Save Person…. A video: new versions of
 * it, then its frame.
 */
export function useEditMenu(ctx: {
  options: Options;
  suggestions: ReturnType<typeof useSuggestions>;
  templates: () => LibraryTemplate[];
  writing: () => boolean;
  change: (m: StoreMedia, ask: ChangeAsk) => void;
  editInComposer: (m: StoreMedia) => void;
  referenceInComposer: (m: StoreMedia) => void;
}) {
  const choices = useItemChoices(),
    me = useMe(),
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
      onSelect: () => videoEdit.mutate({ id: m.id, edit: id }).catch(noop),
    })),
    { ...reference(m), divider: true },
    {
      label: "Save Frame as Image",
      icon: icon(ImageDown),
      onSelect: () => saveFrame.mutate({ id: m.id, at: ctx.options.frameAt?.() ?? 0 }).catch(noop),
    },
  ];
  return (m: StoreMedia, suggest = true): MenuItem[] => {
    if (m.kind === "video") return video(m);
    const editors = media.loaded("image").filter((x) => x.caps.edit);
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
              byLabel(
                editors.map((x) => ({
                  label: x.name || modelName(ready(models), x.id),
                  value: x.id,
                })),
              ),
              choices.editModel(),
              (id) => id && choices.setEditModel(id),
            ),
          ]
        : []),
      ...ideaSections(groups, ideas, {
        label: "Ask for a Change…",
        icon: icon(PenLine),
        onSelect: () =>
          askText({
            title: "Ask for a Change",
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
      reference(m),
      ...(hasPlugin(me, "people")
        ? [{ label: "Save Person…", icon: icon(UserPlus), onSelect: () => openSavePerson([m.id]) }]
        : []),
    ];
  };
}
