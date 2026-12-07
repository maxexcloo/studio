// The prompt's AI tools: Improve Prompt (rewrite), suggested changes and Custom… (Ask for a
// Change), Write Negative and, for a video model with sound, Write Soundtrack; ideas for an empty
// prompt. A change asked for replaces the prompt in place with a summary of what changed and Undo.
import { Badge, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";

import type { Action } from "../../../ui/actions";
import { icons } from "../../../ui/icons";
import { useRemembered } from "../../auth/useRemembered";
import { useReviewFirst } from "../../gallery/viewerReview";
import { CustomDialog } from "../CustomDialog";
import { useAccess } from "./access";
import { type AssistInput, askAssistant, useAssistChoices, useStyles } from "./assistData";
import { assistMenu, choiceActions, improveTemplates, templateTools } from "./assistMenu";
import {
  applyProposal,
  applyWithUndo,
  ideaLabel,
  setStanding,
  undoStanding,
  useStanding,
} from "./assistStore";
import { type Draft, getDraft, setDraft, useDraft } from "./draft";
import { readsNegative, useChatModel } from "./models";
import { useComposerProfile } from "./profile";
import { activeLoras } from "./request";
import { composerMutations } from "./settled";

import classes from "./assistant.module.css";

/** The prompt assistant as the prompt boxes show it, shared by the compact and full composer. */
export type PromptAssist = {
  promptTool?: Action;
  negativeTool?: Action;
  /** The proposal's or idea's label under the prompt. */
  below?: ReactNode;
  /** Undoes a standing proposal or idea; Clear shows as Undo and Escape runs it while set. */
  undo?: () => void;
  /** What the assistant is doing ("Improving Prompt…"), while it works. */
  busy?: string;
  /** Dialogs its tools open, such as Custom Improvement. */
  dialog?: ReactNode;
  /** Ends a standing proposal once the run is sent. */
  done: () => void;
};

const working: Record<string, string> = {
  "ask-change": "Asking for a Change…",
  negative: "Writing Negative…",
  rewrite: "Improving Prompt…",
  song: "Writing Soundtrack…",
};
const changed = "Your inputs changed while the assistant worked. Try again to use them.";

/** `send` sends the draft, which a change does at once while Review Prompt is off. */
export function usePromptAssist(send: () => void): PromptAssist {
  const access = useAccess();
  const chat = useChatModel();
  const { profile } = useComposerProfile();
  const prompt = useDraft((draft) => draft.prompt);
  const kind = useDraft((draft) => draft.kind);
  const referenced = useDraft((draft) => draft.references.length > 0);
  const guidance = useDraft((draft) => draft.settings.guidance_scale);
  const standing = useStanding(prompt);
  const [asking, setAsking] = useState(false);
  const [request, setRequest] = useState("");
  const controller = useRef<AbortController>(undefined);
  const available = Boolean(access.assistant && chat && profile && !profile.cloud);
  const templates = useStyles("change", available && access.library);
  const styles = useStyles("improve", available && access.library);
  const [style, setStyle] = useRemembered("improve-style", "");
  // Shared with the viewer: off, an improvement or change runs as soon as it is written.
  const review = useReviewFirst(true);
  // Suggestions change the prompt as typed, before any proposal.
  const typed = standing?.type === "proposal" ? standing.before.prompt : prompt;
  const choices = useAssistChoices(profile?.id, typed);
  const mode = kind === "video" ? undefined : referenced ? "edit" : "recreate";
  const badge = kind === "video" ? "Animate" : referenced ? "Edit" : "Generate";
  // The action ask-change chose, as the proposal's badge: a recreation generates afresh.
  const badges = { animate: "Animate", edit: "Edit", recreate: "Generate" };
  const assist = useMutation({
    mutationKey: composerMutations.assistant,
    mutationFn: ({ input, base }: { input: AssistInput; base: Draft }) => {
      controller.current = new AbortController();
      return askAssistant(
        chat!,
        {
          ...input,
          generationModel: profile!.id,
          // The writer works with what else shapes the run, seeing the references if it reads images.
          loras: activeLoras(base.loras).map((lora) => lora.name),
          referenceIds: base.references.map((reference) => reference.id),
        },
        controller.current.signal,
      );
    },
    onSuccess: (answer, { input, base }) => {
      const now = getDraft();
      // A change keeps the draft it started from; anything else wants the same prompt and model.
      const before = input.action === "ask-change" && standing ? standing.before : base;
      if (now.kind !== base.kind || now.model !== base.model || now.prompt !== base.prompt)
        return void notifications.show({ message: changed });
      const text = answer.text?.trim();
      if (input.action === "ask-change") {
        applyProposal(
          answer.patch ?? {},
          answer.ignored,
          before,
          answer.action ? badges[answer.action] : badge,
        );
        return void (review.review || send());
      }
      if (!text)
        return void notifications.show({ message: "The assistant returned an empty prompt." });
      if (input.action === "rewrite") {
        applyWithUndo("Prompt improved", (draft) => ({ ...draft, prompt: text }));
        if (!review.review) send();
      } else if (input.action === "negative")
        applyWithUndo("Negative prompt written", (draft) => ({
          ...draft,
          settings: { ...draft.settings, negative_prompt: text },
        }));
      else if (input.action === "song")
        applyWithUndo("Soundtrack written", (draft) => ({
          ...draft,
          prompt: `${draft.prompt.trim()} ${text}`,
        }));
    },
  });
  // A different model, output or references ends work for the old ones.
  useEffect(() => () => controller.current?.abort(), [profile?.id, kind, referenced]);
  const run = (input: AssistInput) => {
    if (assist.isPending) return;
    const base = getDraft();
    if (input.action !== "ask-change" && !base.prompt.trim())
      return void notifications.show({ message: "Write a prompt and choose a model first." });
    assist.mutate({ base, input });
  };
  const askChange = (change: { change?: string; templateId?: string }) =>
    run({
      action: "ask-change",
      prompt: typed,
      ...change,
      // An image draft edits or recreates; a video one lets the assistant choose.
      ...(mode && { mode }),
    });
  const pickIdea = (idea: string) => {
    const before = getDraft();
    setDraft({ ...before, prompt: idea });
    setStanding({ before, label: ideaLabel(idea), prompt: idea, type: "idea" });
    choices.refresh();
  };
  const busy = assist.isPending ? working[assist.variables?.input.action ?? ""] : undefined;
  const negative = available && readsNegative(profile, { guidance_scale: guidance });
  const empty = !typed.trim();
  const suggestionGroup = {
    error: choices.error?.message,
    list: choices.list,
    loading: choices.loading,
    onPick: empty ? pickIdea : (text: string) => askChange({ change: text }),
    onRefresh: choices.refresh,
    surface: "composer" as const,
  };
  const ideasOnly = empty && choices.available;
  const promptTool: Action | undefined =
    busy && assist.variables?.input.action !== "ask-change"
      ? {
          icon: icons.stop,
          id: "assistant",
          label: "Stop Assistance",
          onClick: () => controller.current?.abort(),
        }
      : (available && !empty) || ideasOnly
        ? {
            disabled: assist.isPending,
            icon: icons.assistant,
            id: "assistant",
            label: empty ? "Prompt Ideas" : "Improve Prompt",
            menu: assistMenu({
              settings: empty ? [] : [review.setting],
              custom: empty
                ? []
                : [
                    {
                      icon: icons.custom,
                      id: "custom",
                      label: "Custom…",
                      onClick: () => setAsking(true),
                    },
                  ],
              others: empty
                ? []
                : [
                    [
                      ...(negative
                        ? [
                            {
                              id: "negative",
                              label: "Write Negative",
                              onClick: () => run({ action: "negative", prompt }),
                            },
                          ]
                        : []),
                      ...(kind === "video" && profile?.audio
                        ? [
                            {
                              id: "song",
                              label: "Write Soundtrack",
                              onClick: () => run({ action: "song", prompt }),
                            },
                          ]
                        : []),
                    ],
                  ],
              suggestions: choices.available ? choiceActions(suggestionGroup) : undefined,
              templates: empty
                ? []
                : improveTemplates(styles, style, (templateId) => {
                    if (templateId) setStyle(templateId);
                    run({ action: "rewrite", prompt, ...(templateId && { templateId }) });
                  }),
            }),
            onOpen: choices.load,
          }
        : undefined;
  const negativeTool: Action | undefined =
    negative && !empty
      ? {
          icon: icons.assistant,
          id: "negative-assistant",
          label: "Write Negative",
          onClick: () => run({ action: "negative", prompt }),
        }
      : undefined;
  const undo = standing ? undoStanding : undefined;
  return {
    below: standing && (
      <Text component="span" size="xs" c="dimmed" className={classes.change}>
        {standing.type === "proposal" && (
          <Badge component="span" size="xs" aria-label="Proposed Action">
            {standing.badge}
          </Badge>
        )}
        <span>{standing.label}</span>
      </Text>
    ),
    busy,
    dialog: available && (
      <CustomDialog
        opened={asking}
        onClose={() => setAsking(false)}
        title="Custom Improvement"
        action="Improve"
        draft={{ onChange: setRequest, value: request }}
        tools={[
          templateTools(
            templates.filter(
              (each) => !mode || !each.actions?.length || each.actions.includes(mode),
            ),
            (templateId) => {
              setAsking(false);
              askChange({ templateId });
            },
            choices.list && !empty ? { list: choices.list, onPick: setRequest } : undefined,
          ),
        ]}
        onSend={(change) => {
          setRequest("");
          askChange({ change });
        }}
      />
    ),
    done: () => setStanding(null),
    negativeTool,
    promptTool,
    undo,
  };
}
