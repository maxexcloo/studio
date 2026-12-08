// Edit: an image changes through a change template or the person's words on a model that edits,
// goes to the composer to edit there or as a reference, or is saved as a person. A video saves a
// frame, a reference or a new version played back and forth, reversed, slowed or smoothed.
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { useFlash } from "../../ui/useFlash";
import { useStyles } from "../generation/composer/assistData";
import { assistMenu, styleTemplates } from "../generation/composer/assistMenu";
import { draftFor } from "../generation/composer/draft";
import { preferred } from "../generation/composer/models";
import { itemDraft } from "../generation/openComposer";
import { itemAction } from "./itemActions";
import type { ItemContext } from "./MediaActionsContext";
import { allows } from "./MediaActionsWrites";
import { useModelChoice } from "./modelChoice";
import { useNextSteps } from "./nextSteps";
import { useReviewFirst } from "./viewerReview";

const videoEdits = [
  {
    edit: "loop",
    id: "back-and-forth",
    label: "Back & Forth",
    icon: icons.backAndForth,
  },
  { edit: "reverse", id: "reverse", label: "Reverse", icon: icons.reverse },
  {
    edit: "slow",
    id: "slow-motion",
    label: "Slow Motion",
    icon: icons.slowMotion,
  },
  {
    edit: "smooth",
    id: "smooth-motion",
    label: "Smooth Motion",
    icon: icons.smoothMotion,
  },
];

/** Reference in Composer: the image, or the frame a video shows, joins the image draft. */
function referenceAction(item: StoreMedia, context: ItemContext): Action {
  const { reference } = context.writes;
  return {
    id: "use-reference",
    label: "Reference in Composer",
    icon: icons.reference,
    disabled: reference.isPending,
    onClick: () =>
      reference.mutate(
        { item, ...(item.kind === "video" && { at: context.playback(item) }) },
        {
          onSuccess: (asset) => {
            const draft = draftFor("image");
            context.stage({
              ...draft,
              references: [...draft.references, { id: asset.id, role: "reference" }],
            });
          },
        },
      ),
  };
}

export function useEditAction(item: StoreMedia, context: ItemContext): Action {
  const { access, dialogs, profiles, queued, writer, writes, writing } = context;
  const templates = useStyles("change", access.library && writing && item.kind === "image");
  const [saved, flash] = useFlash<string>();
  const review = useReviewFirst(false);
  // Automatic is Settings › Defaults' Default Edit Model, else the image's own model when it edits,
  // else the first that edits; a remembered choice wins.
  const editors = profiles.filter((profile) => profile.kind === "image" && profile.edit);
  const choice = useModelChoice(
    "edit-model",
    editors,
    preferred(editors, context.work?.editModel, item.model),
  );
  const editor = choice.model;
  const edit = (change: { change?: string; template?: string }, label: string) =>
    context.propose && review.review
      ? context.propose({ label, mode: "edit", model: editor!.id, ...change })
      : writes.edit.mutate(
          {
            generationModel: editor!.id,
            id: item.id,
            mode: "edit",
            model: writer,
            ...change,
          },
          { onSuccess: ({ jobs }) => queued(jobs) },
        );
  const steps = useNextSteps(item, "edit", (change, label) => edit({ change }, label));
  if (item.kind === "video") {
    const { keepFrame, videoEdit } = writes;
    return itemAction("edit", {
      loading: videoEdit.isPending || keepFrame.isPending,
      working: keepFrame.isPending ? "Saving Frame…" : "Writing Edit…",
      menu: [
        [
          {
            id: "save-frame",
            label: saved === `${item.id}:frame` ? "Saved as Image" : "Save Frame as Image",
            icon: icons.saveFrame,
            disabled: keepFrame.isPending,
            keepOpen: true,
            onClick: () =>
              keepFrame.mutate(
                { at: context.playback(item), item },
                { onSuccess: () => flash(`${item.id}:frame`) },
              ),
          },
          referenceAction(item, context),
        ],
        videoEdits.map(({ edit, id, label, icon }) => ({
          id,
          label: saved === `${item.id}:${edit}` ? "Saved as New Version" : label,
          icon,
          disabled: videoEdit.isPending,
          keepOpen: true,
          onClick: () =>
            videoEdit.mutate({ edit, item }, { onSuccess: () => flash(`${item.id}:${edit}`) }),
        })),
      ],
    });
  }
  const busy = writes.edit.isPending;
  const last: Action[] = [
    {
      id: "edit-image",
      label: "Edit in Composer",
      icon: icons.edit,
      disabled: !editor,
      onClick: () =>
        context.stage(
          itemDraft(item, {
            ...context.edited,
            action: "edit",
            model: editor!.id,
            ...(editor!.id !== item.model && { settings: {}, loras: [] }),
            references: [{ id: item.id, role: "reference" }],
          }),
        ),
    },
    referenceAction(item, context),
    ...(access.characters
      ? [
          itemAction("savePerson", {
            label: "Save Person…",
            onClick: () => dialogs.open({ kind: "person" }),
          }),
        ]
      : []),
  ];
  return itemAction("edit", {
    disabled: !editor && !access.characters,
    loading: busy,
    working: "Writing Edit…",
    onOpen: writing ? steps.load : undefined,
    menu: writing
      ? assistMenu({
          settings: [...choice.settings, ...(context.propose ? [review.setting] : [])],
          templates: styleTemplates(
            templates.filter((style) => allows(style, "edit")),
            (style) => ({
              disabled: busy,
              onClick: () => edit({ template: style.id }, style.name),
            }),
          ),
          suggestions: steps.suggestions,
          custom: [
            {
              id: "edit-custom",
              label: "Ask for a Change…",
              icon: icons.custom,
              disabled: busy,
              onClick: () =>
                dialogs.open({
                  kind: "text",
                  request: {
                    title: "Ask for a Change",
                    action: "Edit",
                    label: "Change",
                    send: (change) => edit({ change }, "Ask for a Change"),
                  },
                }),
            },
          ],
          others: [last],
        })
      : [choice.settings, last],
  });
}
