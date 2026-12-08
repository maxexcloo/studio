// Animate: Library themes, up to three modifiers on top of the chosen theme, a length and model, a
// custom motion and a motion prompt to review first. Without a chat model it animates directly.
import { api } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { useRemembered } from "../auth/useRemembered";
import { useAccess } from "../generation/composer/access";
import { useStyles } from "../generation/composer/assistData";
import { assistMenu } from "../generation/composer/assistMenu";
import { type Profile, useChatModel, useProfiles } from "../generation/composer/models";
import { secondsLabel, videoLengths } from "../generation/composer/videoLengths";
import { itemDraft } from "../generation/openComposer";
import { itemAction } from "./itemActions";
import type { ItemContext } from "./MediaActionsContext";
import { useModelChoice } from "./modelChoice";
import { useNextSteps } from "./nextSteps";

const maxModifiers = 3;

/** The local video models that animate an image (from its first frame or as a reference) or a video. */
const animators = (profiles: Profile[], kind: string) =>
  profiles.filter(
    (profile) =>
      profile.kind === "video" &&
      !profile.cloud &&
      (kind === "video" || profile.frames.start || profile.videoReferences > 0),
  );

/**
 * Animate's remembered Length, Model and Modifiers and its themes, which an item's menu and the
 * gallery selection's share; `body` asks for the chosen ones. Automatic runs on the first video
 * model that animates the kind, and Length offers the clips the model makes.
 */
function useAnimateChoices(enabled: boolean, profiles: Profile[], kind: string) {
  const styles = useStyles("animate", enabled);
  const models = animators(profiles, kind);
  const model = useModelChoice("animate-model", models, models[0]);
  const video = model.model;
  const lengths = videoLengths(video?.length);
  const [remembered, setSeconds] = useRemembered("animate-seconds", 0);
  const seconds = lengths.includes(remembered) ? remembered : 0;
  const [modifiers, setModifiers] = useRemembered<string[]>("animate-modifiers", []);
  const offered = styles.filter((style) => style.modifier);
  const ticked = modifiers.filter((id) => offered.some((style) => style.id === id));
  const settings: Action[] = [
    {
      id: "animate-length",
      label: "Length",
      choice: {
        value: String(seconds),
        options: [0, ...lengths].map((value) => ({
          value: String(value),
          label: value ? secondsLabel(value) : "Default",
        })),
        onChange: (value) => setSeconds(Number(value)),
      },
    },
    ...model.settings,
    ...(offered.length
      ? [
          {
            id: "animate-modifiers",
            label: "Modifiers",
            icon: icons.prompt,
            menu: [
              offered.map((style): Action => ({
                id: `modifier:${style.id}`,
                label: style.name,
                checked: ticked.includes(style.id),
                disabled: !ticked.includes(style.id) && ticked.length >= maxModifiers,
                keepOpen: true,
                onClick: () =>
                  setModifiers(
                    ticked.includes(style.id)
                      ? ticked.filter((id) => id !== style.id)
                      : [...ticked, style.id],
                  ),
              })),
            ],
          },
        ]
      : []),
  ];
  return {
    seconds,
    settings,
    video,
    themes: styles.filter((style) => !style.modifier).sort((a, b) => a.name.localeCompare(b.name)),
    body: (ids: number[], model: string | undefined) => ({
      generationModel: video!.id,
      ids,
      model,
      modifiers: ticked,
      ...(seconds ? { seconds } : {}),
    }),
  };
}

/**
 * Animate ▾ for items whose IDs `ids` gives as a theme is chosen (a selection, or a picture from
 * another site imported first): Length, Model, Modifiers, then a theme queues each one.
 */
export function useAnimateEach(
  ids: () => Promise<number[]>,
  run: (work: () => Promise<unknown>) => void,
  busy: boolean,
  available = true,
): Action | false {
  const access = useAccess();
  const writer = useChatModel();
  const { profiles } = useProfiles();
  const writing = access.assistant && Boolean(writer);
  const choices = useAnimateChoices(access.library && writing, profiles, "image");
  if (!available || !writing || !choices.video || !choices.themes.length) return false;
  return itemAction("animate", {
    loading: busy,
    working: "Writing Motion…",
    menu: assistMenu({
      settings: choices.settings,
      templates: choices.themes.map((style) => ({
        id: `animate:${style.id}`,
        label: style.name,
        description: style.description,
        onClick: () =>
          run(async () =>
            api.request("POST /api/plugins/chat/animate", {
              body: { ...choices.body(await ids(), writer), theme: style.id },
            }),
          ),
      })),
    }),
  });
}

/** The selection's Animate ▾: Length, Model, Modifiers, then a theme queues each finished image. */
export const useSelectionAnimate = (
  images: number[],
  run: (work: () => Promise<unknown>) => void,
  busy: boolean,
) => useAnimateEach(async () => images, run, busy, images.length > 0);

export function useAnimateAction(item: StoreMedia, context: ItemContext): Action | null {
  const { access, dialogs, profiles, queued, stage, writer, writes } = context;
  const writing = context.writing;
  // An image animates as a video's start; a video continues on any video model.
  const choices = useAnimateChoices(access.library && writing, profiles, item.kind);
  const { seconds, video } = choices;
  const busy = writes.animate.isPending || writes.motionPrompt.isPending;
  const body = (extra: { instruction?: string; prompt?: string; theme?: string }) => ({
    ...choices.body([item.id], writer),
    ...extra,
  });
  const animate = (extra: { instruction?: string; prompt?: string; theme?: string }) =>
    writes.animate.mutate(body(extra), {
      onSuccess: ({ jobs }) => queued(jobs),
    });
  // An image's motion ideas, each animating what it describes.
  const motion = useNextSteps(item, "motion", (instruction) =>
    animate({ instruction, theme: "custom" }),
  );
  const image = item.kind === "image";
  const review = () =>
    writes.motionPrompt.mutate(body({}), {
      onSuccess: ({ prompts }) => {
        const [draft] = prompts ?? [];
        if (draft?.error) return failure(draft.error);
        dialogs.open({
          kind: "text",
          request: {
            title: "Motion Prompt",
            action: "Animate",
            label: "Motion Prompt",
            value: draft?.prompt ?? "",
            send: (prompt) => animate({ prompt }),
          },
        });
      },
    });
  const inComposer: Action = {
    id: "animate-composer",
    label: "Animate in Composer",
    icon: icons.animate,
    disabled: !video,
    onClick: () =>
      stage(
        itemDraft(item, {
          ...context.edited,
          action: "animate",
          kind: "video",
          model: video!.id,
          settings: seconds ? { seconds } : {},
          loras: [],
          references: [{ id: item.id, role: video!.frames.start ? "start" : "reference" }],
        }),
      ),
  };
  if (!writing)
    return itemAction("animate", {
      disabled: !video || writes.recreate.isPending,
      onClick: () =>
        writes.recreate.mutate(
          { ids: [item.id], kind: "video", model: video!.id, reference: true },
          { onSuccess: queued },
        ),
    });
  return itemAction("animate", {
    disabled: !video,
    loading: busy,
    working: writes.motionPrompt.isPending ? "Writing Motion Prompt…" : "Writing Motion…",
    onOpen: image ? motion.load : undefined,
    menu: assistMenu({
      settings: choices.settings,
      suggestions: image ? motion.suggestions : undefined,
      templates: choices.themes.map((style) => ({
        id: `animate:${style.id}`,
        label: style.name,
        description: style.description,
        disabled: busy,
        onClick: () => animate({ theme: style.id }),
      })),
      custom: [
        {
          id: "animate-custom",
          label: "Custom…",
          icon: icons.custom,
          disabled: busy,
          onClick: () =>
            dialogs.open({
              kind: "text",
              request: {
                title: "Custom Motion",
                action: "Animate",
                label: "Motion",
                placeholder: "What should happen, like “she turns and smiles”",
                send: (instruction) => animate({ instruction, theme: "custom" }),
              },
            }),
        },
        {
          id: "animate-review",
          label: "Review Motion Prompt…",
          icon: icons.review,
          disabled: busy,
          onClick: review,
        },
      ],
      others: [[inComposer]],
    }),
  });
}
