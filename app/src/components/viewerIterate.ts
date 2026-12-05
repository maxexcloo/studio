// The viewer's iterate menus, in legacy's order: Animate, Edit, Recreate and Discover. Writing
// steps (motion prompts, change templates, More Like This) need a chat model; without one each
// menu keeps its direct action through Studio's recreate route.
import { router } from "expo-router";
import { useState } from "react";

import { useAccess } from "@/data/compose";
import type { MediaItem } from "@/data/media";
import { useModelLoading } from "@/data/modelLoading";
import { useChatModel, useProfiles } from "@/data/models";
import { allows, type Style, useStyles, useViewerWrites } from "@/data/viewer";
import { prompt as ask, tap } from "@/ui/feedback";
import type { Action } from "@/ui/types";

import { useAnimate } from "./viewerAnimate";
import { useDiscover } from "./viewerDiscover";

export function useViewerIterate(onQueued?: () => void) {
  const { profiles } = useProfiles();
  const access = useAccess();
  const writer = useChatModel();
  const writing = access.assistant && Boolean(writer);
  const changes = useStyles("change", access.library && writing);
  const writes = useViewerWrites();
  const discover = useDiscover(writer, onQueued);
  const [count, setCount] = useState(1);
  const status = useModelLoading(writes.edit, writes.animate, writes.motionPrompt, writes.more);

  const queued = () => {
    onQueued?.();
    router.navigate("/create");
  };
  const recreate = (
    item: MediaItem,
    body: Omit<Parameters<typeof writes.recreate.mutate>[0], "ids">,
  ) => {
    tap();
    writes.recreate.mutate({ ...body, ids: [item.id] }, { onSuccess: queued });
  };
  const animateMenu = useAnimate({ profiles, queued, recreate, writer, writing });
  const editor = (item: MediaItem) =>
    profiles.find((profile) => profile.id === item.model && profile.edit) ??
    profiles.find((profile) => profile.edit);

  /** Studio writes the change template into the prompt and queues it as an edit or a recreate. */
  const applyTemplate = (
    item: MediaItem,
    template: Style,
    mode: "edit" | "recreate",
    model: string,
  ) => {
    tap();
    writes.edit.mutate(
      { generationModel: model, id: item.id, mode, model: writer, template: template.id },
      { onSuccess: queued },
    );
  };

  /** Studio writes the user's own words into the prompt and queues the edit in one step. */
  const describeChange = async (item: MediaItem, model: string) => {
    const change = await ask({
      confirm: "Edit",
      placeholder: "Make it night",
      title: "Describe a Change",
    });
    if (!change?.trim()) return;
    writes.edit.mutate(
      { change, generationModel: model, id: item.id, mode: "edit", model: writer },
      { onSuccess: queued },
    );
  };

  /** Change templates as one titled section, run as an edit or a recreate. */
  const changeSection = (item: MediaItem, mode: "edit" | "recreate", model: string): Action[] => {
    const templates = changes.filter((style) => allows(style, mode));
    return templates.length
      ? [
          {
            inline: true,
            key: "changes",
            menu: templates.map((style) => ({
              detail: style.description,
              key: style.id,
              onPress: () => applyTemplate(item, style, mode, model),
              title: style.name,
            })),
            onPress: () => undefined,
            title: "With a Change",
          },
        ]
      : [];
  };

  const editMenu = (item: MediaItem, prompt: string): Action | undefined => {
    const edit = item.kind === "image" ? editor(item) : undefined;
    if (!edit) return undefined;
    const direct = () => recreate(item, { kind: "image", model: edit.id, prompt, reference: true });
    const section = [
      ...(writing
        ? [
            {
              key: "describe",
              onPress: () => void describeChange(item, edit.id),
              title: "Describe a Change…",
            },
          ]
        : []),
      ...changeSection(item, "edit", edit.id),
    ];
    if (!section.length)
      return { icon: "iterate", key: "edit", onPress: direct, title: "Edit with Prompt" };
    return {
      icon: "iterate",
      key: "edit",
      menu: [{ key: "prompt", onPress: direct, title: "Edit with Prompt" }, ...section],
      onPress: () => undefined,
      title: "Edit",
    };
  };

  const recreateMenu = (item: MediaItem): Action => {
    const others = profiles.filter(
      (profile) => profile.kind === item.kind && profile.id !== item.model,
    );
    return {
      icon: "vary",
      key: "recreate",
      menu: [
        { key: "again", onPress: () => recreate(item, { count }), title: "Run Again" },
        {
          key: "same-seed",
          onPress: () => recreate(item, { count, sameSeed: true }),
          title: "Run Again, Same Seed",
        },
        ...(others.length
          ? [
              {
                key: "on",
                menu: others.map((profile) => ({
                  detail: profile.status,
                  key: profile.id,
                  onPress: () => recreate(item, { count, model: profile.id }),
                  title: profile.name,
                })),
                onPress: () => undefined,
                title: "Recreate On",
              },
            ]
          : []),
        { key: "preset", onPress: () => void discover.savePreset(item), title: "Save as Preset…" },
        {
          inline: true,
          key: "count",
          menu: [1, 2, 4].map((value) => ({
            key: `count-${value}`,
            onPress: () => setCount(value),
            selected: count === value,
            title: `${value} ${item.kind === "video" ? "Video" : "Image"}${value === 1 ? "" : "s"}`,
          })),
          onPress: () => undefined,
          title: "Count",
        },
        ...changeSection(item, "recreate", item.model),
      ],
      onPress: () => undefined,
      title: "Recreate",
    };
  };

  /** Animate, Edit, Recreate and Discover for one item, each a menu where it has choices. */
  const actions = (item: MediaItem, prompt: string): Action[] =>
    [animateMenu(item), editMenu(item, prompt), recreateMenu(item), discover.menu(item)].filter(
      (action): action is Action => action !== undefined,
    );

  /** Runs the item's settings again with this prompt. */
  const rerun = (item: MediaItem, prompt: string) => recreate(item, { prompt });
  return { actions, rerun, status };
}
