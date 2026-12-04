import { useQuery } from "@tanstack/react-query";
import { Fragment, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import type { MediaItem } from "../../../../shared/media";
import type { ChangeRequest, ImageChangeAction } from "../../../../shared/suggestions";
import { icons } from "../../ui/icons";
import { TextBox } from "../../ui/TextBox";
import { useRemembered } from "../auth/useRemembered";
import {
  ProposalLabel,
  SendButton,
  assistMenu,
  changeTemplates,
  proposalText,
  proposalUndo,
  requestTool,
  useChangeSuggestions,
  useEditableChangeTemplates,
} from "../generation/AskChange";
import { CustomDialog } from "../generation/CustomDialog";
import { assistantQuery } from "../generation/PromptAssistant";
import { askNextSteps, nextStepsQuery } from "../taste/suggestions";
import { useActionProfile } from "./mediaProfiles";
import { type ItemChange, type QueueIteration, useItemChange } from "./useItemChange";
import { useItemState } from "./useItemState";
import { type Iteration, typedPrompt, useMediaReview } from "./useMediaAction";

import classes from "./MediaViewer.module.css";

export type ViewerChange = ImageChangeAction;

/** A tile's Edit or Recreate request, passed to the viewer that carries it out. */
export type ViewerAsk = {
  itemId: string;
  action: ViewerChange;
  count?: number;
  profileId?: string;
  change: { request: ChangeRequest } | { custom: true };
};

export interface ViewerDraftActions {
  /** The current prompt, when changed, and the prompt to base suggestions on. */
  changedPrompt?: string;
  suggestionPrompt?: string;
  pending: boolean;
  pick: (action: ViewerChange, request: ChangeRequest, profileId?: string, count?: number) => void;
  custom: (action: ViewerChange, profileId?: string, count?: number) => void;
}

/**
 * The viewer's prompt and its assistance. The field holds the item's prompt: editing it and
 * pressing Enter or Generate runs it with the item's settings as a new version. Its assistance
 * asks for a suggestion, template or Custom… change through `useItemChange`; tile choices use the
 * same request path. Review Prompt fills the field with a proposal until it is run or undone.
 */
export function useViewerPrompt(
  item: MediaItem,
  iterate: QueueIteration,
  drafts: Map<string, string>,
  proposals: Map<string, ItemChange<string>>,
) {
  const assistant = useQuery(assistantQuery).data;
  const original = typedPrompt(item);
  const [prompt, setText] = useItemState(item.id, () => drafts.get(item.id) ?? original);
  function setPrompt(value: string) {
    setText(value);
    if (value === original) drafts.delete(item.id);
    else drafts.set(item.id, value);
  }
  function clearSubmitted(submitted: string) {
    const saved = drafts.get(item.id);
    if (saved !== undefined && saved !== submitted) return;
    setPrompt(original);
  }
  const field = useRef<HTMLTextAreaElement>(null);
  const [reviewChoice, setReview] = useMediaReview();
  const review = reviewChoice ?? false;
  const reviewPrompt = reviewChoice ?? true;
  const ask = useItemChange<string>(item, {
    iterate,
    review,
    show: (proposal) => setPrompt(proposalText(proposal)),
    saved: proposals,
    restore: setPrompt,
  });
  const pick = (
    action: ViewerChange,
    request: ChangeRequest,
    profileId?: string,
    count?: number,
    fromPrompt = false,
  ) =>
    ask.send(request, prompt, item.type === "video" ? "animate" : action, profileId, {
      freshSeed: fromPrompt,
      count,
      preview: fromPrompt ? reviewPrompt : review,
    });
  const [customAction, setCustomAction] = useItemState<
    (Pick<ViewerAsk, "action" | "profileId" | "count"> & { fromPrompt: boolean }) | null
  >(item.id, null);
  const [customRequest, setCustomRequest] = useItemState(item.id, "");
  const editTemplates = useEditableChangeTemplates(
    JSON.stringify([item.id, customAction, customRequest]),
  );
  const openCustom = (
    action: ViewerChange,
    profileId?: string,
    count?: number,
    fromPrompt = false,
  ) => setCustomAction({ action, profileId, count, fromPrompt });
  // A tile's menu opened the viewer with its choice, asked once the assistant is ready.
  const location = useLocation();
  const navigate = useNavigate();
  const asked = (location.state as { ask?: ViewerAsk } | null)?.ask;
  useEffect(() => {
    if (!asked || asked.itemId !== item.id || !ask.available) return;
    navigate(location, { replace: true, state: { ...location.state, ask: undefined } });
    if ("custom" in asked.change) openCustom(asked.action, asked.profileId, asked.count);
    else pick(asked.action, asked.change.request, asked.profileId, asked.count);
  }, [asked, ask.available, item.id]);
  const base = ask.typed ?? prompt;
  const suggestionPrompt = base === original ? undefined : base;
  const imageAction = item.type === "image" ? customAction?.action : undefined;
  const templates = item.type === "image" ? (assistant?.changes ?? []) : [];
  const customSuggestions = useChangeSuggestions({
    surface: "viewer",
    query: nextStepsQuery(item, suggestionPrompt, imageAction),
    onDemand: true,
    fresh: (refresh) => askNextSteps(item, refresh, suggestionPrompt, imageAction),
    enabled: ask.available && Boolean(customAction),
    onPick: setCustomRequest,
  });
  const sendCustom = (request: string) => {
    if (!customAction) return;
    setCustomAction(null);
    pick(
      customAction.action,
      request,
      customAction.profileId,
      customAction.count,
      customAction.fromPrompt,
    );
  };
  const custom = (
    <CustomDialog
      opened={Boolean(customAction)}
      onClose={() => setCustomAction(null)}
      title={
        item.type === "video"
          ? "Rewrite Video Prompt"
          : imageAction === "edit"
            ? "Custom Edit"
            : "Custom Recreate"
      }
      action={(customAction?.fromPrompt ? reviewPrompt : review) ? "Ask" : "Run"}
      draft={{ value: customRequest, onChange: setCustomRequest }}
      tools={
        ask.available && customAction
          ? [
              requestTool(
                editTemplates(templates, setCustomRequest, ask.pending, imageAction),
                customSuggestions,
              ),
            ]
          : undefined
      }
      onSend={sendCustom}
    />
  );
  const draft: ViewerDraftActions = {
    changedPrompt: prompt.trim() !== original.trim() ? prompt.trim() : undefined,
    suggestionPrompt,
    pending: ask.pending,
    pick,
    custom: openCustom,
  };
  return {
    item,
    original,
    prompt,
    setPrompt,
    clearSubmitted,
    field,
    ask,
    templates,
    custom,
    draft,
    openCustom,
    pick,
    reviewPrompt,
    setReview,
  };
}

type ViewerPromptState = ReturnType<typeof useViewerPrompt>;

/** The prompt field, at the top of the viewer's action bar. At rest it is one line; focused, all. */
export function ViewerPrompt({
  state,
  iterate,
  pending,
}: {
  state: ViewerPromptState;
  iterate: QueueIteration;
  pending?: Iteration;
}) {
  const {
    item,
    original,
    prompt,
    setPrompt,
    clearSubmitted,
    field,
    ask,
    templates,
    custom,
    draft,
    openCustom,
    reviewPrompt,
    setReview,
  } = state;
  const change = ask.proposal;
  const [mode, setMode] = useRemembered<ViewerChange>("viewer-prompt-change", "recreate");
  const { menu: editProfiles, profileId: selectedEdit } = useActionProfile("image");
  const editProfileId = mode === "edit" ? selectedEdit : undefined;
  const generate = ask.freshSeed && change?.action !== "edit";
  const running = pending?.kind === "prompt" || (pending?.kind === "animate" && Boolean(change));
  const [requested, setRequested] = useState<{ itemId: string; prompt?: string }>();
  const queried = requested?.itemId === item.id && requested;
  const base = queried ? queried.prompt : undefined;
  const pick = (request: ChangeRequest) =>
    state.pick(mode, request, editProfileId, undefined, true);
  const imageAction = item.type === "image" ? mode : undefined;
  const suggestions = useChangeSuggestions({
    surface: "viewer",
    query: nextStepsQuery(item, base, imageAction),
    onDemand: true,
    fresh: (refresh) => askNextSteps(item, refresh, base, imageAction),
    enabled: ask.available && Boolean(queried),
    disabled: ask.pending || !queried,
    onPick: pick,
  });
  const tools = ask.available
    ? [
        {
          id: "viewer-changes",
          label: "AI",
          heading: false,
          icon: icons.assistant,
          menu: [
            ...proposalUndo(change && ask.undo),
            ...assistMenu({
              settings: [
                ...(imageAction
                  ? [
                      {
                        id: "viewer-prompt-change",
                        label: "Suggestion Action",
                        disabled: ask.pending,
                        choice: {
                          value: mode,
                          options: [
                            { value: "edit", label: "Edit" },
                            { value: "recreate", label: "Recreate" },
                          ],
                          onChange: (value: string) =>
                            setMode(value === "edit" ? "edit" : "recreate"),
                        },
                      },
                    ]
                  : []),
                ...(imageAction === "edit" ? editProfiles : []),
                {
                  id: "review",
                  label: "Review Prompt",
                  icon: icons.review,
                  checked: reviewPrompt,
                  keepOpen: true,
                  disabled: ask.pending,
                  onClick: () => setReview(!reviewPrompt),
                },
              ],
              suggestions,
              ...changeTemplates(
                templates,
                pick,
                () => openCustom(mode, editProfileId, undefined, true),
                ask.pending,
                imageAction,
              ),
              ...(item.type === "video" && {
                custom: [
                  {
                    id: "rewrite-video",
                    label: "Rewrite Video Prompt…",
                    icon: icons.custom,
                    disabled: ask.pending,
                    onClick: () => openCustom(mode, editProfileId, undefined, true),
                  },
                ],
              }),
              last: [],
            }),
          ],
          onOpen: () => {
            setRequested({ itemId: item.id, prompt: draft.suggestionPrompt });
          },
        },
      ]
    : [];
  const submit = change
    ? {
        label: generate ? "Generate" : "Run",
        disabled: !prompt.trim() || running || ask.pending,
        onSubmit: () => {
          setPrompt(prompt);
          ask.run(prompt, () => clearSubmitted(prompt));
        },
      }
    : {
        label: "Generate",
        disabled: !prompt.trim() || prompt.trim() === original.trim() || running || ask.pending,
        onSubmit: () =>
          iterate({ kind: "prompt", prompt: prompt.trim(), operation: "image" }, () =>
            clearSubmitted(prompt),
          ),
      };
  function keys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!submit.disabled) submit.onSubmit();
    }
  }
  const send = (
    <SendButton
      label={submit.label}
      disabled={submit.disabled || running}
      onClick={submit.onSubmit}
    />
  );
  return (
    <>
      <TextBox
        ref={field}
        aria-label="Prompt"
        placeholder="Prompt…"
        variant="unstyled"
        autosize
        oneLine
        expandWithin="[data-viewer-actions]"
        minRows={1}
        maxRows={4}
        className={classes.prompt}
        below={
          change && (
            <ProposalLabel
              proposal={change}
              before={original}
              labels={generate ? { recreate: "Generate" } : undefined}
            />
          )
        }
        value={prompt}
        readOnly={ask.pending || running || change?.action === "upscale"}
        onChange={setPrompt}
        onKeyDown={keys}
        tools={tools}
        reset={change ? prompt : original}
        send={send}
        busy={ask.pending ? "Asking for a Change…" : undefined}
      />
      <Fragment key={item.id}>{custom}</Fragment>
    </>
  );
}
