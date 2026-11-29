import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";

import type { CardKind } from "../../../../shared/characters";
import { recreationPrompt } from "../../../../shared/media";
import type { VariationDirection } from "../../../../shared/suggestions";
import { post } from "../../api";
import type { MediaItem } from "../../types";
import { type Action, type ActionGroups, ActionMenuItems } from "../../ui/ActionBar";
import { copyText } from "../../ui/clipboard";
import { compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { useFlash } from "../../ui/useFlash";
import { useGroupFeature } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { useStartCard } from "../characters/useCardFrom";
import {
  type ComparisonLocationState,
  comparisonMembersQuery,
  comparisonOf,
} from "../compare/queries";
import { useStageComparison } from "../compare/variants";
import {
  assistMenu,
  changeTemplates,
  instructionTemplates,
  requestTool,
  useChangeSuggestions,
} from "../generation/AskChange";
import { CustomDialog } from "../generation/CustomDialog";
import { defaultProfile, useDraft, useGeneration } from "../generation/GenerationProvider";
import { useOpenComposer } from "../generation/openComposer";
import {
  generationCountLimit,
  isProfile,
  profileForBackend,
  takesReferences,
} from "../generation/payload";
import { type AssistantOption, assistantQuery } from "../generation/PromptAssistant";
import { queueQuery, useQueueAction } from "../generation/Queue";
import { useGalleryReference } from "../generation/references";
import {
  askMotionIdeas,
  askNextSteps,
  motionIdeasQuery,
  nextStepsQuery,
} from "../taste/suggestions";
import { AnimateDialog } from "./AnimateDialog";
import { videoGif } from "./download";
import { automaticEditProfile } from "./editProfile";
import { itemAction, itemActionGroups } from "./itemActions";
import { useSettingsText } from "./MediaDetails";
import { useActionProfile } from "./mediaProfiles";
import { SaveResultPresetDialog } from "./MediaResultDialogs";
import type { MediaTransferActions } from "./mediaShare";
import { galleryKey } from "./queries";
import { ReportIssueDialog, issues, useReportIssue } from "./ReportIssueDialog";
import { useUpscaleAction } from "./UpscaleControls";
import { useItemChange } from "./useItemChange";
import { useItemMutation } from "./useItemMutation";
import {
  type AnimateRequest,
  type Iteration,
  animateProfileQuery,
  typedPrompt,
  useAnimateLengthSetting,
  useAnimateModifiers,
  useAnimateReview,
  useAnimateTemplates,
  useMediaAction,
  useMediaIteration,
  useMediaReview,
} from "./useMediaAction";
import { useMediaRating } from "./useMediaRating";
import { usePrefetchResultSuggestions } from "./usePrefetchResultSuggestions";
import { useRecreateAction } from "./useRecreate";
import { useTryAgain } from "./useTryAgain";
import { VariationDialog, keepAndVaryAction } from "./VariationDialog";
import { type VideoEdit, useVideoEdit } from "./videoEdits";
import { type GalleryState, galleryKind, viewerPath, viewerPathId } from "./viewerLink";
import type { ViewerAsk, ViewerChange, ViewerDraftActions } from "./ViewerPrompt";

/**
 * An action whose options come to one runs that option itself, so no submenu holds just one.
 * Animate loads templates as it opens. Discover and Upscale can hold a choice that differs from
 * the menu's name.
 */
function withoutLoneOption(action: Action): Action {
  const options = action.menu?.flat() ?? [];
  if (options.length !== 1 || ["animate", "discover", "upscale"].includes(action.id)) return action;
  const [option] = options;
  return {
    ...action,
    menu: undefined,
    link: option.link,
    onClick: option.onClick,
    keepOpen: option.keepOpen,
    disabled: action.disabled || option.disabled,
    loading: action.loading || option.loading,
  };
}

/** A failed item's Retry; the new pending tile replaces it (`onRetried` gets the new job). */
function useRetryAction(
  item: MediaItem,
  retryInStage: boolean,
  onRetried?: (jobId: string) => void,
): Action | null {
  const failed = !retryInStage && item.status === "failed" && Boolean(item.jobId);
  // Only a failed item reads the queue, so others don't re-render on each of its polls.
  const queue = useQuery({ ...queueQuery, subscribed: failed });
  const retry = useQueueAction(item.jobId);
  const tryAgain = useTryAgain([item]);
  if (!failed) return null;
  const job = queue.data?.jobs.find((job) => job.id === item.jobId);
  if (queue.error)
    return itemAction("retry", {
      label: "Refresh",
      icon: icons.refresh,
      onClick: () => void queue.refetch(),
    });
  if (!job)
    return queue.isPending
      ? itemAction("retry", { label: "Loading Generation Status", icon: Loader, disabled: true })
      : null;
  if (job.status !== "failed") return null;
  return itemAction("retry", {
    disabled: retry.isPending,
    keepOpen: true,
    onClick: async () => {
      const replacement = (await tryAgain([job.id])).get(job.id);
      if (replacement) onRetried?.(replacement);
    },
  });
}

/** The milliseconds into a video the viewer is showing, or undefined (its last frame) elsewhere. */
function viewerFrame(item: MediaItem) {
  const player = document.querySelector<HTMLVideoElement>(
    `video[data-media-id="${CSS.escape(item.id)}"]`,
  );
  return player ? Math.round(player.currentTime * 1000) : undefined;
}

/** Save Frame as Image: the frame a video is showing (else its last) as an image under Uploads. */
function useSaveFrame(item: MediaItem): Action {
  const cache = useQueryClient();
  // Its confirmation, like its progress, shows only on the item saved from.
  const [saved, flash] = useFlash<string>();
  const save = useItemMutation(item.id, "save-frame", {
    mutationFn: () =>
      post("/api/gallery/frame", { galleryItemId: item.id, frame: viewerFrame(item) ?? "last" }),
    onSuccess: () => {
      flash(item.id);
      void cache.invalidateQueries({ queryKey: galleryKey });
    },
  });
  return {
    id: "save-frame",
    label: saved === item.id ? "Saved to Uploads" : "Save Frame as Image",
    icon: saved === item.id ? Check : icons.saveFrame,
    disabled: save.isPending,
    loading: save.isPending,
    keepOpen: true,
    onClick: () => save.mutate(),
  };
}

/**
 * Edit › Use as Reference: adds the image to the composer's references. Where the composer's model
 * takes none, it moves to one that does (the account's default first) and says so. A video gives
 * the frame showing in the viewer, or its last frame from elsewhere.
 */
function useReferenceAction(
  item: MediaItem,
  onApplied: (destination?: "composer") => void,
): Action | null {
  const { profile, profiles, models, selectProfile } = useGeneration();
  const { input } = useDraft();
  const reference = useGalleryReference(item.id);
  const location = useLocation();
  const openComposer = useOpenComposer();
  if (!profile) return null;
  const takes = takesReferences(profile, input.profileBackend);
  const fallback = takes
    ? undefined
    : [defaultProfile(models.data, input.kind), ...profiles].find(
        (candidate) =>
          candidate?.kind === input.kind && candidate.ready !== false && takesReferences(candidate),
      );
  const video = item.type === "video";
  return {
    id: "use-reference",
    label: video ? "Use Frame as Reference" : "Use as Reference",
    icon: icons.reference,
    disabled: !(takes || fallback) || reference.isPending,
    keepOpen: true,
    onClick: () => {
      if (fallback) selectProfile(fallback);
      reference.mutate(
        { ...item, frame: video ? viewerFrame(item) : undefined },
        {
          onSuccess: () => {
            const kind = galleryKind(location.pathname);
            onApplied(kind ? "composer" : undefined);
            if (kind) openComposer(kind, { returnToSource: true });
          },
        },
      );
    },
  };
}

/**
 * Edit › Use as Character, Use as Outfit and Use as Scene: each opens its Library section with a new
 * card started from the image and what its chat called it, where the prompt assistant can describe it.
 */
function useCardActions(item: MediaItem, onApplied: (destination: "route") => void): Action[] {
  const characters = useGroupFeature("characters");
  const startCard = useStartCard();
  if (!characters || item.type !== "image") return [];
  const start = (kind: CardKind) => () => {
    onApplied("route");
    startCard(kind, item);
  };
  return [
    {
      id: "make-character",
      label: "Use as Character",
      icon: icons.character,
      onClick: start("characters"),
    },
    { id: "make-outfit", label: "Use as Outfit", icon: icons.outfit, onClick: start("outfits") },
    { id: "make-scene", label: "Use as Scene", icon: icons.scene, onClick: start("scenes") },
  ];
}

interface MediaActionOptions {
  transfer: MediaTransferActions;
  compare?: boolean;
  /** The viewer's current draft and its editor. Else a prompt change opens the viewer first. */
  draft?: ViewerDraftActions;
  /** Queues a new run; the viewer's joins its strip. Defaults to queueing it directly. */
  iterate?: (iteration: Iteration) => void;
  onApplied?: (destination?: "composer" | "route") => void;
  onCompare?: () => void;
  onSavePreset: () => void;
  /** Opens Animate's dialog: Custom…, or any template or suggested motion under Review Prompt. */
  onAnimate: (choice: AnimateRequest) => void;
  /** Runs an Edit or Recreate request in the background from a tile when Review Prompt is off. */
  onChange?: (mode: ViewerChange, request: string, profileId?: string, count?: number) => void;
  /** Opens Custom Edit/Recreate from a tile without opening the viewer when Review Prompt is off. */
  onCustomChange?: (mode: ViewerChange, profileId?: string, count?: number) => void;
  onVary: (
    direction: VariationDirection | "explore",
    prompt: string,
    onApplied: (destination?: "composer") => void,
  ) => void;
  onDelete: () => void;
  /** Opens Report's Other Issue… dialog. */
  onReport: () => void;
  onReportQueued?: (jobId: string) => void;
  onRetried?: (jobId: string) => void;
  onVersionChange?: (id: string, active: boolean) => void;
  retryInStage?: boolean;
}

/**
 * The one media action definition for the viewer bar and tile menus: labels, options and
 * availability, placed in their order (itemActions.ts).
 */
export function useMediaActions(
  item: MediaItem,
  {
    transfer,
    compare,
    draft,
    iterate,
    onApplied = () => {},
    onCompare,
    onSavePreset,
    onAnimate,
    onChange,
    onCustomChange,
    onVary,
    onDelete,
    onReport,
    onReportQueued,
    onRetried,
    onVersionChange,
    retryInStage = false,
  }: MediaActionOptions,
): ActionGroups {
  const action = useMediaAction(item, onApplied);
  const iteration = useMediaIteration(item);
  const client = useQueryClient();
  const run = iterate ?? ((next: Iteration) => iteration.mutate(next));
  // Runs from the item, also the viewer's own, share its pending state.
  const running = iteration.variables?.kind;
  const stage = useStageComparison();
  const changedPrompt = draft?.changedPrompt;
  const variants = useItemMutation(item.id, "compare", {
    mutationFn: () => stage.fromItem(item, changedPrompt).then(() => onApplied("composer")),
  });
  const comparison = comparisonOf(useQuery(comparisonMembersQuery).data, item);
  const settingsText = useSettingsText(item);
  const retry = useRetryAction(item, retryInStage, onRetried);
  const reference = useReferenceAction(item, onApplied);
  const cards = useCardActions(item, onApplied);
  const recreate = useRecreateAction(item, onApplied);
  const variationPrompt = changedPrompt ?? (typedPrompt(item) || item.prompt || "");
  // An upload recreates on the composer's model from its prompt, suggested prompt or caption.
  const recreateAction = item.uploaded
    ? recreate
    : {
        id: "prompt-composer",
        label: "Recreate in Composer",
        icon: icons.recreate,
        disabled: action.isPending,
        onClick: () => action.mutate({ operation: "image", prompt: changedPrompt }),
      };
  const saveFrame = useSaveFrame(item);
  const videoEdit = useVideoEdit(item);
  // A video edit's menu stays open while it saves, then its item says so for a moment.
  const [edited, flashEdited] = useFlash<string>();
  const editAction = (
    id: string,
    label: string,
    icon: LucideIcon,
    kind: VideoEdit["kind"],
  ): Action => ({
    id,
    label: edited === `${item.id}:${kind}` ? "Saved as New Version" : label,
    icon: edited === `${item.id}:${kind}` ? Check : icon,
    disabled: videoEdit.isPending,
    keepOpen: true,
    onClick: () =>
      videoEdit.mutate({ kind }, { onSuccess: () => flashEdited(`${item.id}:${kind}`) }),
  });
  const location = useLocation();
  const navigate = useNavigate();
  const rating = useMediaRating(item);
  const report = useReportIssue(item, onReportQueued);
  const ready = item.status === "done" && Boolean(item.url);
  const gif = ready ? videoGif(item) : null;
  const image = ready && item.type === "image";
  const video = ready && item.type === "video";
  const upscale = useUpscaleAction(item, {
    ready,
    compare,
    onCompare,
    onVersionChange,
  });
  const assistant = useQuery(assistantQuery);
  const assisted = Boolean(assistant.data?.available);
  // The queue writes variations of this image or its set with the run's settings.
  const more = useItemMutation(item.id, "more-like", {
    mutationFn: (scope: "image" | "set") =>
      post("/api/result-sets/more", { itemId: item.id, scope }),
    onSuccess: () =>
      void Promise.all(
        [queueQuery.queryKey, galleryKey].map((queryKey) => client.invalidateQueries({ queryKey })),
      ),
  });
  const moreLike: Action[] =
    ready && assisted
      ? [
          ...(image &&
          (item.jobId
            ? !item.uploaded && (item.prompt?.trim() || typedPrompt(item).trim())
            : recreationPrompt(item))
            ? [
                {
                  id: "more-like-image",
                  label: "More Like This",
                  icon: icons.moreLikeThis,
                  disabled: more.isPending,
                  onClick: () => more.mutate("image"),
                },
              ]
            : []),
          ...(item.jobId && !item.uploaded && item.resultSet
            ? [
                {
                  id: "more-like-set",
                  label: "More Like This Set",
                  icon: icons.moreLikeThis,
                  disabled: more.isPending,
                  onClick: () => more.mutate("set"),
                },
              ]
            : []),
        ]
      : [];
  // Animate says why no model can run before anything queues.
  const [review, setReview] = useAnimateReview();
  const { menu: animateProfiles, profileId: animationProfileId } = useActionProfile("video");
  const { menu: editProfiles, profileId: selectedEdit, profiles } = useActionProfile("image");
  // Recreate makes as many as the original did until a count is chosen.
  const [savedCount, setRecreateCount] = useRemembered<number | null>("recreate-count", null);
  const original = profiles?.find((profile) =>
    item.settings?.profileId
      ? isProfile(profile, item.settings.profileId)
      : profile.model === item.model,
  );
  const recreateProfile = profileForBackend(
    original,
    typeof item.settings?.profileBackend === "string" ? item.settings.profileBackend : undefined,
    Array.isArray(item.settings?.referenceAssets) && item.settings.referenceAssets.length > 0,
    Array.isArray(item.settings?.loras) && item.settings.loras.length > 0,
  );
  const countLimit = generationCountLimit(recreateProfile, item.type);
  const recreateCount = Math.min(savedCount ?? (Number(item.settings?.count) || 1), countLimit);
  const automaticEdit = image && automaticEditProfile(profiles || [], item);
  const editProfileId =
    selectedEdit ||
    (automaticEdit &&
    (item.settings?.profileId
      ? automaticEdit.id !== item.settings.profileId
      : automaticEdit.model !== item.model)
      ? automaticEdit.id
      : undefined);
  const length = useAnimateLengthSetting(item, animationProfileId);
  const animation = useQuery({
    ...animateProfileQuery(item, animationProfileId),
    enabled: image || video,
    placeholderData: keepPreviousData,
  });
  // Nothing can animate: the whole Animate greys out.
  const unanimatable = Boolean(animation.error);
  // A video's templates continue the clip from its last frame; it keeps the clip's own
  // model unless videos run on Cloud.
  const animateDisabled =
    iteration.isPending ||
    action.isPending ||
    length.loading ||
    ((!video || Boolean(animationProfileId)) && !animation.data);
  const templates = useAnimateTemplates(animation.data?.sound);
  const modifiers = useAnimateModifiers();
  const request = {
    profileId: animationProfileId,
    modifiers: modifiers.ticked,
    source: changedPrompt,
  };
  const templateItem = (template: AssistantOption): Action => ({
    id: `animate-${template.id}`,
    label: `${template.label}${template.id === "custom" ? "…" : ""}`,
    description: template.id === "custom" ? undefined : template.description,
    icon: template.id === "custom" ? icons.custom : undefined,
    marker: template.uncensored ? icons.uncensored : undefined,
    disabled: animateDisabled,
    onClick:
      template.id === "custom" || review
        ? () => onAnimate({ ...request, theme: template.id })
        : () => run({ ...request, kind: "animate", theme: template.id }),
  });
  // Load the image's saved motions when its Animate menu opens.
  const [motionsFor, setMotionsFor] = useState<string>();
  const motions = useChangeSuggestions({
    surface: "animate",
    query: motionIdeasQuery(item),
    fresh: () => askMotionIdeas(item, true),
    enabled: motionsFor === item.id,
    disabled: animateDisabled,
    onPick: (instruction) =>
      review
        ? onAnimate({ ...request, theme: "custom", instruction })
        : run({ ...request, kind: "animate", theme: "custom", instruction }),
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
  const [reviewChanges, setReviewChanges] = useMediaReview();
  // A tile opens the viewer only when Review Prompt is on; otherwise changes run in the background.
  const openViewer = (
    mode: ViewerChange,
    change: ViewerAsk["change"],
    profileId?: string,
    count?: number,
  ) => {
    onApplied("route");
    const { chat, set, show, similar, turn } = (location.state as GalleryState | null) || {};
    navigate(viewerPath(item), {
      state: {
        chat,
        set,
        show,
        similar,
        turn,
        viewer: true,
        ask: { itemId: item.id, action: mode, change, profileId, count } satisfies ViewerAsk,
      },
    });
  };
  const pick = (mode: ViewerChange, request: string) => {
    const profileId = mode === "edit" ? editProfileId : undefined;
    const count = mode === "recreate" ? recreateCount : undefined;
    if (draft) return draft.pick(mode, request, profileId, count);
    if (reviewChanges || !onChange) return openViewer(mode, { request }, profileId, count);
    onApplied();
    onChange(mode, request, profileId, count);
  };
  const custom = (mode: ViewerChange) => {
    const profileId = mode === "edit" ? editProfileId : undefined;
    const count = mode === "recreate" ? recreateCount : undefined;
    if (draft) return draft.custom(mode, profileId, count);
    if (reviewChanges || !onCustomChange)
      return openViewer(mode, { custom: true }, profileId, count);
    onApplied();
    onCustomChange(mode, profileId, count);
  };
  const assistedChanges = ready && assisted;
  // Capture a viewer's draft only when its menu opens, so typing doesn't ask for new suggestions.
  const [suggestions, setSuggestions] = useState<{
    id: string;
    mode: ViewerChange;
    prompt?: string;
  }>();
  const suggestionOptions = (mode: ViewerChange) => {
    const requested = suggestions?.id === item.id && suggestions.mode === mode;
    const prompt = requested ? suggestions.prompt : undefined;
    return {
      surface: "viewer" as const,
      query: nextStepsQuery(item, prompt, mode),
      fresh: () => askNextSteps(item, true, prompt, mode),
      enabled: assistedChanges && requested,
      disabled: draft?.pending || iteration.isPending,
      onPick: (request: string) => {
        if (!draft?.pending && !iteration.isPending) pick(mode, request);
      },
    };
  };
  const steps = {
    edit: useChangeSuggestions(suggestionOptions("edit")),
    recreate: useChangeSuggestions(suggestionOptions("recreate")),
  };
  const openChanges = (mode: ViewerChange) => () =>
    setSuggestions({ id: item.id, mode, prompt: draft?.suggestionPrompt });
  // With no model that edits images, Edit's changes grey out rather than failing when picked.
  const noEdits = image && !automaticEdit;
  const changeMenu = (mode: ViewerChange, others: ActionGroups, last: Action[]) =>
    assistMenu({
      settings: [
        ...(mode === "edit" ? editProfiles : []),
        ...(mode === "recreate" && !item.uploaded && countLimit > 1
          ? [
              {
                id: "recreate-count",
                label: "Count",
                choice: {
                  value: String(recreateCount),
                  options: Array.from({ length: countLimit }, (_, index) => {
                    const count = String(index + 1);
                    return { value: count, label: count };
                  }),
                  onChange: (value: string) => setRecreateCount(Number(value)),
                },
              },
            ]
          : []),
        ...(assistedChanges
          ? [
              {
                id: "review",
                label: "Review Prompt",
                icon: icons.review,
                checked: Boolean(reviewChanges),
                keepOpen: true,
                onClick: () => setReviewChanges(!reviewChanges),
              },
            ]
          : []),
      ],
      suggestions: assistedChanges && !(mode === "edit" && noEdits) ? steps[mode] : undefined,
      ...(assistedChanges
        ? changeTemplates(
            assistant.data?.changes ?? [],
            (request) => pick(mode, request),
            () => custom(mode),
            draft?.pending || iteration.isPending || (mode === "edit" && noEdits),
            mode,
          )
        : { templates: [] }),
      others,
      last,
    });
  // Discovery from this image, A–Z: More Like This, the gallery ranked by likeness to it
  // (GalleryPage reads `similar`), and its comparisons.
  const discovery: Action[] = [
    ...(image && assistedChanges && variationPrompt.trim()
      ? [keepAndVaryAction((direction) => onVary(direction, variationPrompt, onApplied))]
      : []),
    ...moreLike,
    ...(image
      ? [
          {
            id: "similar",
            label: "Similar",
            icon: icons.similar,
            onClick: () => {
              onApplied("route");
              navigate("/images", { state: { similar: item.id } satisfies GalleryState });
            },
          },
        ]
      : []),
    // Not on the comparison's own page.
    ...(image && comparison && location.pathname !== `/compare/${comparison}`
      ? [
          {
            id: "open-comparison",
            label: "Open Comparison",
            icon: icons.compareSideBySide,
            onClick: () => {
              const { pathname, search, hash } = location;
              const fromResult = viewerPathId(pathname)
                ? { id: item.id, path: pathname + search + hash }
                : undefined;
              if (!fromResult) onApplied("route");
              navigate(`/compare/${encodeURIComponent(comparison)}`, {
                state: { fromResult } satisfies ComparisonLocationState,
              });
            },
          },
        ]
      : []),
  ].sort((a, b) => compareNames(String(a.label), String(b.label)));
  const actions = [
    retry,
    (image || video) &&
      itemAction("animate", {
        loading: running === "animate" || action.isPending,
        disabled: unanimatable,
        onOpen: motionsOffered ? () => setMotionsFor(item.id) : undefined,
        menu: assistMenu({
          loading: assistant.isPending,
          settings: [
            length,
            ...(modifiers.offered.length ? [modifiers.settingsAction()] : []),
            ...animateProfiles,
            ...reviewItems,
          ],
          suggestions: motionsOffered ? motions : undefined,
          templates: templates.filter((template) => template.id !== "custom").map(templateItem),
          custom: templates.filter((template) => template.id === "custom").map(templateItem),
          last: [
            video
              ? {
                  id: "extend",
                  label: "Extend in Composer",
                  icon: icons.extend,
                  disabled: animateDisabled,
                  onClick: () =>
                    action.mutate({
                      operation: "extend",
                      prompt: changedPrompt,
                      profileId: animationProfileId,
                    }),
                }
              : {
                  id: "animate-composer",
                  label: "Animate in Composer",
                  icon: icons.animate,
                  disabled: animateDisabled,
                  onClick: () =>
                    action.mutate({
                      operation: "animate",
                      prompt: changedPrompt,
                      profileId: animationProfileId,
                    }),
                },
          ],
        }),
      }),
    // An image edit uses the result as its reference. A video's Edit saves a new version.
    ready &&
      itemAction("edit", {
        loading: videoEdit.isPending,
        onOpen: image ? openChanges("edit") : undefined,
        menu: image
          ? changeMenu(
              "edit",
              [[...cards.slice(0, 2), ...(reference ? [reference] : []), ...cards.slice(2)]],
              [
                {
                  id: "edit-image",
                  label: "Edit in Composer",
                  icon: icons.edit,
                  disabled: noEdits || action.isPending,
                  onClick: () =>
                    action.mutate({
                      operation: "refine",
                      prompt: changedPrompt,
                      profileId: editProfileId,
                    }),
                },
              ],
            )
          : [
              [saveFrame, ...(reference ? [reference] : [])],
              [
                editAction("back-and-forth", "Back & Forth", icons.backAndForth, "loop"),
                editAction("reverse", "Reverse", icons.reverse, "reverse"),
                editAction("slow-motion", "Slow Motion", icons.slowMotion, "slow"),
                editAction("smooth-motion", "Smooth Motion", icons.smoothMotion, "smooth"),
              ],
            ],
      }),
    // Recreate uses the draft prompt with the recorded settings, preserving the original inputs.
    itemAction(ready ? "recreate" : "edit", {
      disabled: !ready && action.isPending,
      loading: running === "regenerate" || running === "repeat" || variants.isPending,
      onClick: ready
        ? undefined
        : () => action.mutate({ operation: "image", prompt: changedPrompt }),
      onOpen: ready ? openChanges("recreate") : undefined,
      menu: !ready
        ? undefined
        : item.uploaded
          ? image
            ? changeMenu("recreate", [], [recreateAction])
            : [[recreateAction]]
          : changeMenu(
              "recreate",
              [
                [
                  {
                    id: "new-seed",
                    label: "Run Again",
                    icon: icons.shuffle,
                    disabled: changedPrompt === "",
                    description: changedPrompt === "" ? "Write a prompt first" : undefined,
                    onClick: () =>
                      run({ kind: "regenerate", prompt: changedPrompt, count: recreateCount }),
                  },
                  {
                    id: "exact-repeat",
                    label: "Run Again, Same Seed",
                    icon: icons.sameSeed,
                    disabled: changedPrompt === "",
                    description: changedPrompt === "" ? "Write a prompt first" : undefined,
                    onClick: () => run({ kind: "repeat", prompt: changedPrompt }),
                  },
                  ...(image && item.jobId
                    ? [
                        {
                          id: "save-result-preset",
                          label: "Save as Preset…",
                          icon: icons.preset,
                          onClick: onSavePreset,
                        },
                      ]
                    : []),
                ],
              ],
              [
                ...(image
                  ? [
                      {
                        id: "compare-models",
                        label: "Compare in Composer",
                        icon: icons.compare,
                        disabled: variants.isPending,
                        loading: variants.isPending,
                        onClick: () => variants.mutate(),
                      },
                    ]
                  : []),
                recreateAction,
              ],
            ),
    }),
    upscale,
    discovery.length > 0 && itemAction("discover", { menu: [discovery] }),
    ready &&
      itemAction("like", {
        pressed: item.rating === "liked",
        onClick: rating.like,
      }),
    // In the Disliked view, a disliked item's Dislike restores it.
    ready &&
      itemAction("dislike", {
        pressed: item.rating === "disliked",
        onClick: rating.dislike,
      }),
    ready &&
      assisted &&
      itemAction("report", {
        loading: report.isPending,
        menu: [
          issues.map((issue) => ({
            id: `report:${issue}`,
            label: issue,
            icon: icons.assistant,
            disabled: report.isPending,
            onClick: () => report.mutate(issue),
          })),
          [{ id: "report-custom", label: "Other Issue…", icon: icons.custom, onClick: onReport }],
        ],
      }),
    itemAction("share", {
      menu: [
        [
          {
            id: "copy-details",
            label: "Copy Details",
            icon: icons.copyDetails,
            onClick: () => void copyText(settingsText(), "Details"),
          },
          {
            id: "copy-prompt",
            label: "Copy Prompt",
            icon: icons.copyPrompt,
            onClick: () => void copyText(item.prompt || "", "Prompt"),
          },
          // A video also downloads as a GIF, beside it rather than in a submenu.
          ...(gif
            ? [{ id: "download-gif", label: "Download GIF", icon: icons.download, link: gif }]
            : []),
          ...(ready
            ? [
                {
                  id: "download",
                  label: gif ? "Download Video" : "Download",
                  icon: icons.download,
                  link: transfer.download,
                },
              ]
            : []),
          // Phones that share natively also share it as a file.
          ...(ready && transfer.canShare
            ? [
                {
                  id: "share-file",
                  label: "Share",
                  icon: icons.share,
                  disabled: transfer.sharing,
                  loading: transfer.sharing,
                  keepOpen: !transfer.shareReady,
                  onClick: () => void transfer.share(),
                },
              ]
            : []),
        ],
      ],
    }),
    itemAction("delete", { onClick: onDelete }),
  ];
  return itemActionGroups(
    actions.filter((entry): entry is Action => !!entry).map(withoutLoneOption),
  );
}

/**
 * Animate's and Report's dialogs for an item's actions: spread the handlers into its
 * options and render `dialogs` where they outlive a closing menu.
 */
export function useMediaDialogs(
  item: MediaItem,
  iterate?: (iteration: Iteration) => void,
  onQueued?: (jobId: string) => void,
) {
  const [animating, setAnimating] = useState<AnimateRequest | null>(null);
  const [reporting, setReporting] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [customChange, setCustomChange] = useState<{
    mode: ViewerChange;
    profileId?: string;
    count?: number;
  } | null>(null);
  const [customRequest, setCustomRequest] = useState("");
  const [varying, setVarying] = useState<{
    direction: VariationDirection | "explore";
    prompt: string;
    onApplied: (destination?: "composer") => void;
  }>();
  const iteration = useMediaIteration(item);
  const run = iterate ?? ((next: Iteration) => iteration.mutate(next));
  const change = useItemChange<string>(item, {
    iterate: run,
    review: false,
    show: () => {},
    restore: () => {},
  });
  const assistant = useQuery(assistantQuery).data;
  const imageAction = item.type === "image" ? customChange?.mode : undefined;
  const templates = item.type === "image" ? (assistant?.changes ?? []) : [];
  const customSuggestions = useChangeSuggestions({
    surface: "viewer",
    query: nextStepsQuery(item, undefined, imageAction),
    fresh: () => askNextSteps(item, true, undefined, imageAction),
    enabled: change.available && Boolean(customChange),
    onPick: setCustomRequest,
  });
  const sendChange = (mode: ViewerChange, request: string, profileId?: string, count?: number) =>
    change.send(request, typedPrompt(item), item.type === "video" ? "animate" : mode, profileId, {
      preview: false,
      count,
    });
  const sendCustom = (request: string) => {
    if (!customChange) return;
    setCustomChange(null);
    sendChange(customChange.mode, request, customChange.profileId, customChange.count);
  };
  return {
    handlers: {
      onAnimate: setAnimating,
      onChange: sendChange,
      onCustomChange: (mode: ViewerChange, profileId?: string, count?: number) =>
        setCustomChange({ mode, profileId, count }),
      onReport: () => setReporting(true),
      onVary: (
        direction: VariationDirection | "explore",
        prompt: string,
        onApplied: (destination?: "composer") => void,
      ) => setVarying({ direction, prompt, onApplied }),
      onReportQueued: onQueued,
      onSavePreset: () => setSavingPreset(true),
    },
    dialogs: (
      <>
        {savingPreset && (
          <SaveResultPresetDialog item={item} onClose={() => setSavingPreset(false)} />
        )}
        {animating && (
          <AnimateDialog
            item={item}
            onQueued={onQueued}
            {...animating}
            onClose={() => setAnimating(null)}
          />
        )}
        {customChange && (
          <CustomDialog
            opened
            onClose={() => setCustomChange(null)}
            title={
              item.type === "video"
                ? "Rewrite Video Prompt"
                : imageAction === "edit"
                  ? "Custom Edit"
                  : "Custom Recreate"
            }
            action="Run"
            draft={{ value: customRequest, onChange: setCustomRequest }}
            tools={
              change.available
                ? [
                    requestTool(
                      instructionTemplates(
                        templates,
                        (request) => {
                          setCustomRequest(request);
                          sendCustom(request);
                        },
                        change.pending,
                        imageAction,
                      ),
                      customSuggestions,
                    ),
                  ]
                : undefined
            }
            onSend={sendCustom}
          />
        )}
        {reporting && (
          <ReportIssueDialog item={item} onQueued={onQueued} onClose={() => setReporting(false)} />
        )}
        {varying && (
          <VariationDialog item={item} {...varying} onClose={() => setVarying(undefined)} />
        )}
      </>
    ),
  };
}

/**
 * The shared actions as menu items, mounted while a menu is open; a gallery tile's menu starts with
 * Select, alone, which starts selecting with its item selected.
 */
export function MediaActionMenu({
  item,
  onSelect,
  ...options
}: MediaActionOptions & { item: MediaItem; onSelect?: () => void }) {
  usePrefetchResultSuggestions(item);
  const groups = useMediaActions(item, options).flatMap((group) =>
    group.some(({ id }) => id === "discover" || id === "share")
      ? group.map((action) => action.menu?.flat() ?? [action])
      : [group],
  );
  return (
    <ActionMenuItems
      groups={
        onSelect
          ? [[{ id: "select", label: "Select", icon: icons.select, onClick: onSelect }], ...groups]
          : groups
      }
    />
  );
}
