// The viewer's Animate menu (Extend for a video): Library themes, a custom instruction, a reviewed
// motion prompt, length and up to three modifiers. Without a chat model it animates directly.
import { useState } from "react";

import { useAccess } from "@/data/compose";
import type { MediaItem } from "@/data/media";
import type { Profile } from "@/data/models";
import { useStyles, useViewerWrites } from "@/data/viewer";
import { notify, prompt as ask, tap } from "@/ui/feedback";
import type { Action } from "@/ui/types";

const LENGTHS = [4, 6, 8, 10];
const MAX_MODIFIERS = 3;

type Recreate = (
  item: MediaItem,
  body: { kind?: string; model?: string; reference?: boolean },
) => void;

export function useAnimate({
  profiles,
  queued,
  recreate,
  writer,
  writing,
}: {
  profiles: Profile[];
  queued: () => void;
  recreate: Recreate;
  writer: string | undefined;
  writing: boolean;
}) {
  const access = useAccess();
  const animateStyles = useStyles("animate", access.library && writing);
  const writes = useViewerWrites();
  const [seconds, setSeconds] = useState<number>();
  const [modifiers, setModifiers] = useState<string[]>([]);
  const animator = (item: MediaItem) =>
    profiles.find(
      (profile) => profile.kind === "video" && (item.kind === "video" || profile.references > 0),
    );

  const animate = (
    item: MediaItem,
    extra: { instruction?: string; prompt?: string; theme?: string },
  ) => {
    const video = animator(item);
    if (!video) return;
    tap();
    writes.animate.mutate(
      {
        generationModel: video.id,
        ids: [item.id],
        model: writer,
        modifiers,
        ...(seconds ? { seconds } : {}),
        ...extra,
      },
      { onSuccess: queued },
    );
  };

  return (item: MediaItem): Action | undefined => {
    const video = animator(item);
    if (!video) return undefined;
    const title = item.kind === "video" ? "Extend" : "Animate";
    if (!writing)
      return {
        icon: "video",
        key: "animate",
        onPress: () => recreate(item, { kind: "video", model: video.id, reference: true }),
        title,
      };
    const themes = animateStyles.filter((style) => !style.modifier);
    const extras = animateStyles.filter((style) => style.modifier);
    const review = () =>
      writes.motionPrompt.mutate(
        {
          generationModel: video.id,
          ids: [item.id],
          model: writer,
          modifiers,
          ...(seconds ? { seconds } : {}),
        },
        {
          onSuccess: async ({ prompts }) => {
            const draft = prompts?.[0];
            if (draft?.error) return notify(draft.error, "warning");
            const edited = await ask({
              confirm: title,
              title: "Motion Prompt",
              value: draft?.prompt ?? "",
            });
            if (edited) animate(item, { prompt: edited });
          },
        },
      );
    return {
      icon: "video",
      key: "animate",
      menu: [
        ...themes.map((style) => ({
          detail: style.description,
          key: style.id,
          onPress: () => animate(item, { theme: style.id }),
          title: style.name,
        })),
        {
          key: "custom",
          onPress: async () => {
            const instruction = await ask({
              confirm: title,
              placeholder: "What should happen",
              title: "Custom Motion",
            });
            if (instruction) animate(item, { instruction, theme: "custom" });
          },
          title: "Custom…",
        },
        { key: "review", onPress: review, title: "Review Motion Prompt…" },
        {
          inline: true,
          key: "length",
          menu: [undefined, ...LENGTHS].map((value) => ({
            key: `length-${value ?? "default"}`,
            onPress: () => setSeconds(value),
            selected: seconds === value,
            title: value ? `${value} Seconds` : "Model Default",
          })),
          onPress: () => undefined,
          title: "Length",
        },
        ...(extras.length
          ? [
              {
                inline: true,
                key: "modifiers",
                menu: extras.map((style) => ({
                  disabled: !modifiers.includes(style.id) && modifiers.length >= MAX_MODIFIERS,
                  key: style.id,
                  onPress: () =>
                    setModifiers((chosen) =>
                      chosen.includes(style.id)
                        ? chosen.filter((id) => id !== style.id)
                        : [...chosen, style.id],
                    ),
                  selected: modifiers.includes(style.id),
                  title: style.name,
                })),
                onPress: () => undefined,
                title: "Modifiers",
              },
            ]
          : []),
      ],
      onPress: () => undefined,
      title,
    };
  };
}
