// Animate: Library themes, up to three modifiers on top of the chosen theme, a length, a custom
// motion and a motion prompt to review first. Without a chat model it animates directly.
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { useRemembered } from "../auth/useRemembered";
import { assistMenu } from "../generation/composer/assistMenu";
import { itemDraft } from "../generation/openComposer";
import { itemAction } from "./itemActions";
import type { ItemContext } from "./MediaActionsContext";
import { useStyles } from "./MediaActionsWrites";

const lengths = [4, 6, 8, 10];
const maxModifiers = 3;

export function useAnimateAction(item: StoreMedia, context: ItemContext): Action | null {
  const { access, dialogs, profiles, queued, stage, writer, writes } = context;
  const writing = context.writing;
  const styles = useStyles("animate", access.library && writing);
  const [seconds, setSeconds] = useRemembered("animate-seconds", 0);
  const [modifiers, setModifiers] = useRemembered<string[]>("animate-modifiers", []);
  // An image animates as a video's start; a video continues on any video model.
  const video = profiles.find(
    (profile) =>
      profile.kind === "video" &&
      !profile.cloud &&
      (item.kind === "video" || profile.frames.start || profile.videoReferences > 0),
  );
  const busy = writes.animate.isPending || writes.motionPrompt.isPending;
  const offered = styles.filter((style) => style.modifier);
  const ticked = modifiers.filter((id) => offered.some((style) => style.id === id));
  const body = (extra: { instruction?: string; prompt?: string; theme?: string }) => ({
    generationModel: video!.id,
    ids: [item.id],
    model: writer,
    modifiers: ticked,
    ...(seconds ? { seconds } : {}),
    ...extra,
  });
  const animate = (extra: { instruction?: string; prompt?: string; theme?: string }) =>
    writes.animate.mutate(body(extra), {
      onSuccess: ({ jobs }) => queued(jobs),
    });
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
  const themes = styles.filter((style) => !style.modifier);
  return itemAction("animate", {
    disabled: !video,
    loading: busy,
    menu: assistMenu({
      settings: [
        {
          id: "animate-length",
          label: "Length",
          choice: {
            value: String(seconds),
            options: [0, ...lengths].map((value) => ({
              value: String(value),
              label: value ? `${value} s` : "Default",
            })),
            onChange: (value) => setSeconds(Number(value)),
          },
        },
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
      ],
      templates: themes
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((style) => ({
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
