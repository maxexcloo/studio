// Recreate: run the item again, on its seed or another model, with a change, as a preset, or
// from the composer as a draft or a comparison.
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { useRemembered } from "../auth/useRemembered";
import { useStyles } from "../generation/composer/assistData";
import { assistMenu, styleTemplates } from "../generation/composer/assistMenu";
import { object } from "../generation/composer/models";
import { presetData, usePresetChanges } from "../generation/composer/presetData";
import { itemDraft } from "../generation/openComposer";
import { itemAction } from "./itemActions";
import type { ItemContext } from "./MediaActionsContext";
import { allows } from "./MediaActionsWrites";
import { useNextSteps } from "./nextSteps";
import { useRecreateWithAI } from "./recreateWithAI";
import { useReviewFirst } from "./viewerReview";

const counts = [1, 2, 3, 4, 5, 6, 7, 8];

export function useRecreateAction(item: StoreMedia, context: ItemContext): Action {
  const { access, dialogs, profiles, queued, writer, writes, writing } = context;
  const image = item.kind === "image";
  // The edit route changes images alone, so a video's change always waits in the viewer's field.
  const asks = image || Boolean(context.propose);
  const templates = useStyles("change", access.library && writing && asks);
  // As many as the original made until a count is chosen.
  const [chosen, setCount] = useRemembered("recreate-count", 0);
  const count = chosen || Number(object(item.params).n) || 1;
  const { put } = usePresetChanges();
  const busy = writes.recreate.isPending || writes.edit.isPending;
  const recreate = (body: { model?: string; sameSeed?: boolean }) =>
    writes.recreate.mutate(
      { ids: [item.id], count, ...context.edited, ...body },
      { onSuccess: queued },
    );
  const review = useReviewFirst(false);
  const change = (body: { change?: string; template?: string }, label: string) =>
    context.propose && (review.review || !image)
      ? context.propose({ count, label, mode: "recreate", model: item.model, ...body })
      : writes.edit.mutate(
          { count, id: item.id, mode: "recreate", model: writer, ...body },
          { onSuccess: ({ jobs }) => queued(jobs) },
        );
  const steps = useNextSteps(item, "recreate", (text, label) => change({ change: text }, label));
  const others = profiles.filter(
    (profile) =>
      profile.kind === (item.kind === "video" ? "video" : "image") && profile.id !== item.model,
  );
  const runs: Action[] = [
    {
      id: "new-seed",
      label: "Run Again",
      icon: icons.shuffle,
      disabled: busy,
      onClick: () => recreate({}),
    },
    {
      id: "exact-repeat",
      label: "Run Again, Same Seed",
      icon: icons.sameSeed,
      disabled: busy,
      onClick: () => recreate({ sameSeed: true }),
    },
    ...(others.length
      ? [
          {
            id: "recreate-on",
            label: "Recreate On",
            icon: icons.routing,
            menu: [
              others.map((profile) => ({
                id: `recreate-on:${profile.id}`,
                label: profile.name,
                disabled: busy,
                onClick: () => recreate({ model: profile.id }),
              })),
            ],
          },
        ]
      : []),
    ...(access.library
      ? [
          {
            id: "save-result-preset",
            label: "Save as Preset…",
            icon: icons.preset,
            onClick: () =>
              dialogs.open({
                kind: "name",
                request: {
                  title: "Save as Preset",
                  action: "Save",
                  label: "Preset",
                  value: profiles.find((profile) => profile.id === item.model)?.name ?? "",
                  send: (name) =>
                    put.mutate({
                      data: presetData(itemDraft(item), undefined, item.model),
                      id: `${item.model}-${Date.now().toString(36)}`,
                      name,
                      version: 0,
                    }),
                },
              }),
          },
        ]
      : []),
  ];
  const withAI = useRecreateWithAI(item, context);
  const composer: Action[] = [
    ...withAI,
    ...(access.compare && item.kind === "image"
      ? [
          {
            id: "compare-models",
            label: "Compare in Composer",
            icon: icons.compare,
            onClick: () =>
              context.stage(
                itemDraft(item, {
                  compare: {
                    axis: "model",
                    models: [item.model],
                    seeds: 2,
                    sizes: [],
                    loras: [],
                    without: false,
                    mix: false,
                  },
                }),
              ),
          },
        ]
      : []),
    itemAction("prompt-composer", {
      onClick: () => context.stage(itemDraft(item, context.edited)),
    }),
  ];
  const settings: Action[] = [
    ...(context.propose && image ? [review.setting] : []),
    {
      id: "recreate-count",
      label: "Count",
      choice: {
        value: String(count),
        options: counts.map((value) => ({
          value: String(value),
          label: String(value),
        })),
        onChange: (value) => setCount(Number(value)),
      },
    },
  ];
  const changes = templates.filter((style) => allows(style, "recreate"));
  return itemAction("recreate", {
    loading: busy,
    working: writes.edit.isPending ? "Writing Change…" : "Recreating…",
    onOpen: writing && image ? steps.load : undefined,
    menu: writing
      ? assistMenu({
          settings,
          templates: styleTemplates(changes, (style) => ({
            id: `recreate-change:${style.id}`,
            disabled: busy,
            onClick: () => change({ template: style.id }, style.name),
          })),
          suggestions: image ? steps.suggestions : undefined,
          custom: asks
            ? [
                {
                  id: "recreate-custom",
                  label: "Ask for a Change…",
                  icon: icons.custom,
                  disabled: busy,
                  onClick: () =>
                    dialogs.open({
                      kind: "text",
                      request: {
                        title: "Ask for a Change",
                        action: "Recreate",
                        label: "Change",
                        send: (text) => change({ change: text }, "Ask for a Change"),
                      },
                    }),
                },
              ]
            : [],
          others: [runs, composer],
        })
      : [settings, runs, composer],
  });
}
