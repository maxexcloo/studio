import {
  ArrowLeftRight,
  Bandage,
  FileCog,
  ImageDown,
  ImagePlus,
  IterationCw,
  PenLine,
  Pencil,
  Rewind,
  Snail,
  SquareDashed,
  Waves,
} from "lucide";

import type { LibraryTemplate, StoreMedia } from "../../api/types.gen";
import { useItemChoices } from "../../app/item-choices";
import { useReviewFirst } from "../../app/review-first";
import { allows, templateGroups } from "../../app/template-menu";
import { firstReady } from "../../data/models";
import { SHORTCUTS } from "../../lib/shortcut-keys";
import { keyHint } from "../../lib/shortcuts";
import { useReadsImages } from "../../queries/assistant";
import { noop } from "../../queries/client";
import { useSaveFrame, useVideoEdit } from "../../queries/edits";
import { offered, useMediaModels, useModelName } from "../../queries/models";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byHeading, byLabel, choice, each, group, onEach } from "../../ui/menu-items";
import { useTakesReferences } from "../composer/submit";
import { ABOUT } from "./about";
import { type ChangeAsk } from "./change";
import { type Fix, openFix } from "./dialogs";
import { ideaSections, reviewRow } from "./idea-sections";
import { type Options } from "./item-jobs";
import type { useSuggestions } from "./suggestions";

const VIDEO_EDITS = [
  ["Back & Forth", "loop", ArrowLeftRight, "Loops forwards, then back."],
  ["Reverse", "reverse", Rewind, undefined],
  ["Slow Motion", "slow", Snail, "Half speed, frames added."],
  ["Smooth Motion", "smooth", Waves, "Doubles the frame rate."],
] as const;

/** The model an item is edited on, as its Edit menu's row, where there are several. */
export function useEditSettings() {
  const choices = useItemChoices(),
    modelName = useModelName(),
    media = useMediaModels();
  return (m: StoreMedia): MenuItem[] => {
    const editors =
      m.kind === "video"
        ? choices.clipEditors(m)
        : offered(media.loaded("image"), choices.editModel(m)).filter((x) => x.caps.edit);
    // A clip's own editors are few, and Fast's or Quality's may take no clip.
    const classes = m.kind === "video" ? [] : choices.classes.rows("edit");
    const model = (items: StoreMedia[]) =>
      choice(
        "Model",
        <Icon of={FileCog} />,
        [
          { label: choices.unpicked(items, "edit"), value: "" },
          ...classes.map((x) => ({ label: x.name, value: x.id })),
          ...byHeading(
            editors.map((x) => ({ ...x, name: x.name || modelName(x.id) })),
            (x) => ({ label: x.name, value: x.id }),
          ),
        ],
        choices.picked(items, "edit", [...classes, ...editors]),
        (id) => choices.setModel(items, "edit", id ?? ""),
      );
    return editors.length > 1 ? [{ ...model([m]), several: ({ items }) => model(items) }] : [];
  };
}

/**
 * An item's Edit menu. An image: Model, LoRAs and Check Prompt; the change templates A–Z and Custom…; the assistant's
 * suggestions and Refresh; then the composer, Iterate and the changes to one part of it. A video: the same settings, the change templates and
 * Custom… where a video model takes a clip, then new versions of it, then its frame.
 */
export function useEditMenu(ctx: {
  options: Options;
  suggestions: ReturnType<typeof useSuggestions>;
  /** The LoRAs setting, under Model. */
  loras: (m: StoreMedia) => MenuItem[];
  templates: () => LibraryTemplate[];
  writing: () => boolean;
  /** `now` runs it without a review, as each of a selection does. */
  change: (m: StoreMedia, ask: ChangeAsk, now?: boolean) => void;
  editInComposer: (m: StoreMedia) => void;
  /** Opens the composer's mask editor on the item, on `model`, which takes a mask. */
  maskInComposer: (m: StoreMedia, model: string) => void;
  /** Repairs part of the item, on `model`, which takes a mask; false when it couldn't be sent. */
  fix: (m: StoreMedia, model: string, fix: Fix) => Promise<boolean>;
  referenceInComposer: (items: StoreMedia[]) => void;
  /** Starts an Iterate trail from the picture; none on a trail, whose own Continue From Here does. */
  iterate?: (m: StoreMedia) => void;
}) {
  const choices = useItemChoices(),
    settings = useEditSettings(),
    review = useReviewFirst(),
    media = useMediaModels(),
    videoEdit = useVideoEdit(),
    saveFrame = useSaveFrame(),
    takesReferences = useTakesReferences(),
    reads = useReadsImages();
  const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
  // The change templates for an action, run by the assistant, and Custom…; none without it.
  const changes = (m: StoreMedia, ideas: ReturnType<typeof ctx.suggestions.items>) =>
    ideaSections(
      ctx.writing()
        ? templateGroups(
            ctx.templates().filter((t) => allows(t, "edit")),
            (t) => ({
              onSelect: () => ctx.change(m, { template: t.id, name: t.name }),
              several: each((x) => ctx.change(x, { template: t.id, name: t.name }, true)),
            }),
          )
        : [],
      ideas,
      {
        label: "Custom…",
        description: "Makes a change you describe.",
        icon: icon(PenLine),
        onSelect: () =>
          askText({
            title: "Custom Change",
            label: "Change",
            action: "Edit",
            placeholder: "Make it night, keep the framing — or list several changes/prompts",
            long: true,
            enter: true,
            run: (change) => ctx.change(m, { change }),
          }),
      },
    );
  const reviewing = () => (ctx.writing() ? [reviewRow(review)] : []);
  const reference = (m: StoreMedia): MenuItem => ({
    label: "Reference in Composer",
    icon: icon(ImagePlus),
    disabled: !takesReferences(),
    onSelect: () => ctx.referenceInComposer([m]),
    // Pictures go together, and a clip only gives the frame its viewer shows.
    several:
      m.kind === "image"
        ? ({ items, done }) => ({
            onSelect: () => {
              ctx.referenceInComposer(items);
              done([]);
            },
          })
        : undefined,
  });
  const video = (m: StoreMedia, added: MenuItem[]): MenuItem[] => [
    ...(choices.clipModel(m)
      ? [
          ...settings(m),
          ...ctx.loras(m),
          ...reviewing(),
          ...changes(m, { options: [], refresh: [] }),
        ]
      : []),
    ...byLabel([
      ...VIDEO_EDITS.map(([label, id, of, description]) => ({
        label,
        description,
        icon: icon(of),
        ...onEach(m, (x) => videoEdit.mutate({ id: x.id, edit: id }).catch(noop)),
      })),
      ...added,
    ]).map((row, i) => ({ ...row, divider: i === 0 && !!choices.clipModel(m) })),
    // Its frame's two rows are one group, whichever leads it.
    ...[
      reference(m),
      {
        label: "Save Frame as Image",
        description: ABOUT.saveFrame,
        icon: icon(ImageDown),
        // Outside the viewer no frame is showing, so the clip's last one is saved.
        ...onEach(m, (x) =>
          saveFrame
            .mutate({ id: x.id, at: ctx.options.frameAt?.() ?? Math.max(0, x.duration - 0.01) })
            .catch(noop),
        ),
      },
    ].map((item, i) => ({ ...item, divider: i === 0 })),
  ];
  const editable = (m: StoreMedia) =>
    offered(media.loaded("image"), choices.editModel(m)).filter((x) => x.caps.edit);
  /** `added` are a selection's own rows, which join a clip's new versions. */
  const menu = (m: StoreMedia, added: MenuItem[] = []): MenuItem[] => {
    if (m.kind === "video") return video(m, added);
    const editors = editable(m);
    // Fix This and Paint Mask stay on the Edit model where it takes a mask, else the first ready one that does.
    const inpainters = editors.filter((x) => x.caps.inpaint);
    const masker = inpainters.find((x) => x.id === choices.editModel(m)) ?? firstReady(inpainters);
    const ideas = ctx.writing() ? ctx.suggestions.items("edit", m) : { options: [], refresh: [] };
    return [
      ...settings(m),
      ...ctx.loras(m),
      ...reviewing(),
      ...changes(m, ideas),
      ...group(
        byLabel([
          {
            label: "Edit in Composer",
            icon: icon(Pencil),
            disabled: !editors.length,
            hint: ctx.options.keys === "viewer" ? keyHint(SHORTCUTS.Viewer.edit.keys) : undefined,
            onSelect: () => ctx.editInComposer(m),
          },
          ...(ctx.iterate
            ? [
                {
                  label: "Continue in Iterate",
                  icon: icon(IterationCw),
                  onSelect: () => ctx.iterate!(m),
                },
              ]
            : []),
          ...(masker && ctx.writing() && reads.data
            ? [
                {
                  label: "Fix This…",
                  description: "Repairs only the fault you name.",
                  icon: icon(Bandage),
                  onSelect: () => openFix(m, (fix) => ctx.fix(m, masker.id, fix)),
                },
              ]
            : []),
          ...(masker
            ? [
                {
                  label: "Paint Mask…",
                  description: "Changes only the area you paint.",
                  icon: icon(SquareDashed),
                  onSelect: () => ctx.maskInComposer(m, masker.id),
                },
              ]
            : []),
          reference(m),
        ]),
      ),
    ];
  };
  /** Edit in Composer, as its row runs it: nothing while no model edits. */
  const canCompose = (m: StoreMedia) => editable(m).length > 0;
  const inComposer = (m: StoreMedia) => void (canCompose(m) && ctx.editInComposer(m));
  return Object.assign(menu, { canCompose, inComposer, reference: ctx.referenceInComposer });
}
