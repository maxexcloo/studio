import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { MediaItem } from "../../types";
import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { assistMenu, useChangeSuggestions } from "../generation/AskChange";
import { type AssistantOption, assistantQuery } from "../generation/PromptAssistant";
import { askMotionIdeas, motionIdeasQuery } from "../taste/suggestions";
import { itemAction } from "./itemActions";
import { useActionProfile } from "./mediaProfiles";
import {
  type AnimateRequest,
  type Iteration,
  animateProfileQuery,
  useAnimateLengthSetting,
  useAnimateModifiers,
  useAnimateReview,
  useAnimateTemplates,
} from "./useMediaAction";

/** The Animate menu uses the same settings, availability and options on every image surface. */
export function useAnimateAction(
  item: MediaItem,
  {
    busy,
    loading,
    source,
    manualPrompt,
    onRun,
    onReview,
    onEdit,
  }: {
    busy: boolean;
    loading: boolean;
    source?: string;
    manualPrompt?: boolean;
    onRun: (request: Extract<Iteration, { kind: "animate" }>) => void;
    onReview: (request: AnimateRequest) => void;
    onEdit: (profileId?: string, prompt?: string) => void;
  },
) {
  const ready = item.status === "done" && Boolean(item.url);
  const image = ready && item.type === "image";
  const video = ready && item.type === "video";
  const [review, setReview] = useAnimateReview();
  const { menu: profiles, profileId } = useActionProfile("video");
  const length = useAnimateLengthSetting(item, profileId);
  const animation = useQuery({
    ...animateProfileQuery(item, profileId),
    enabled: image || video,
    placeholderData: keepPreviousData,
  });
  const assistant = useQuery(assistantQuery);
  const assisted = Boolean(assistant.data?.available);
  // Continuing a video can use its own model when none is selected.
  const disabled = busy || length.loading || ((!video || Boolean(profileId)) && !animation.data);
  const templates = useAnimateTemplates(animation.data?.sound);
  const modifiers = useAnimateModifiers();
  const request = { profileId, modifiers: modifiers.ticked, source };
  const pick = (choice: Pick<AnimateRequest, "theme" | "instruction">) => {
    if ((choice.theme === "custom" && !choice.instruction) || review)
      onReview({ ...request, ...choice });
    else onRun({ kind: "animate", ...request, ...choice });
  };
  const templateItem = (template: AssistantOption): Action => ({
    id: `animate-${template.id}`,
    label: `${template.label}${template.id === "custom" ? "…" : ""}`,
    description: template.id === "custom" ? undefined : template.description,
    icon: template.id === "custom" ? icons.custom : undefined,
    marker: template.uncensored ? icons.uncensored : undefined,
    disabled,
    onClick: () => pick({ theme: template.id }),
  });
  // The menu opens a read of this result's saved motion ideas, when offered.
  const [motionsFor, setMotionsFor] = useState<string>();
  const motions = useChangeSuggestions({
    surface: "animate",
    query: motionIdeasQuery(item, manualPrompt),
    fresh: () => askMotionIdeas(item, true),
    enabled: motionsFor === item.id,
    disabled,
    onPick: (instruction) =>
      manualPrompt ? onEdit(profileId, instruction) : pick({ theme: "custom", instruction }),
  });
  const motionsOffered = image && assisted;
  const reviewItems = assisted
    ? [
        {
          id: "animate-review",
          label: "Review Prompt",
          icon: icons.review,
          checked: review,
          keepOpen: true,
          onClick: () => setReview(!review),
        },
      ]
    : [];
  if (!image && !video) return null;
  return itemAction("animate", {
    loading,
    disabled: Boolean(animation.error),
    onOpen: motionsOffered ? () => setMotionsFor(item.id) : undefined,
    menu: assistMenu({
      loading: assistant.isPending,
      settings: [
        length,
        ...(modifiers.offered.length ? [modifiers.settingsAction()] : []),
        ...profiles,
        ...reviewItems,
      ],
      suggestions: motionsOffered ? motions : undefined,
      templates: templates.filter((template) => template.id !== "custom").map(templateItem),
      custom: manualPrompt
        ? []
        : templates.filter((template) => template.id === "custom").map(templateItem),
      last: [
        {
          id: video ? "extend" : manualPrompt ? "animate-prompt" : "animate-composer",
          label: video
            ? "Extend in Composer"
            : manualPrompt
              ? "Motion Prompt…"
              : "Animate in Composer",
          icon: video ? icons.extend : icons.animate,
          disabled,
          onClick: () => onEdit(profileId),
        },
      ],
    }),
  });
}
