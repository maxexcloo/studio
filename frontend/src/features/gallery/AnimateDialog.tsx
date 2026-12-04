import { Alert, Button, Modal, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { TextEntrySheet } from "../../ui/TextEntrySheet";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";
import { assistMenu, requestTool, useChangeSuggestions } from "../generation/AskChange";
import { assistantQuery } from "../generation/PromptAssistant";
import { askMotionIdeas, motionIdeasQuery } from "../taste/suggestions";
import { animateThemeActions } from "./animateThemes";
import {
  type AnimateRequest,
  animateProfileQuery,
  useAnimateReview,
  useAnimateTemplates,
  useAnimateWriter,
  useMediaIteration,
} from "./useMediaAction";

import textClasses from "../../ui/TextBox.module.css";

/**
 * Animate's dialog for a theme. Custom Animation first asks for the instruction, with Suggestions
 * of what could happen written from the image; under Review
 * Prompt First the assistant then writes the motion prompt for editing (a full-screen sheet on
 * phones), and Run queues exactly the prompt shown. Otherwise the theme queues as the menu would.
 */
export function AnimateDialog({
  item,
  onQueued,
  theme,
  source,
  instruction: chosen,
  profileId,
  modifiers,
  manual = false,
  onClose,
}: AnimateRequest & {
  item: MediaItem;
  onQueued?: (jobId: string) => void;
  manual?: boolean;
  onClose: () => void;
}) {
  const phone = usePhone();
  useReturnFocus();
  const id = useId();
  const iteration = useMediaIteration(item, true);
  const submitted = {
    onSuccess: (jobId: string) => {
      onQueued?.(jobId);
      onClose();
    },
  };
  const [review] = useAnimateReview();
  const writer = useAnimateWriter(item);
  const [instruction, setInstruction] = useState(chosen ?? "");
  const [pickedTheme, setPickedTheme] = useState<string>();
  const chosenTheme = pickedTheme ?? theme;
  const choice = useQuery({ ...animateProfileQuery(item, profileId), enabled: theme === "custom" });
  const offeredThemes = useAnimateTemplates(choice.data?.sound);
  const [prompt, setPrompt] = useState(manual ? (chosen ?? "") : "");
  const writing = useRef<AbortController>(null);
  const asking = !manual && theme === "custom" && !chosen && writer.isIdle;
  const assistant = useQuery(assistantQuery);
  const available = Boolean(assistant.data?.available);
  const offered = available && item.type === "image";
  const templates = animateThemeActions(
    offeredThemes,
    (id) => {
      setPickedTheme(id);
      animate({ theme: id });
    },
    iteration.isPending,
  );
  const themeLabel = offeredThemes.find(({ id }) => id === pickedTheme)?.label;
  const canAnimate = Boolean(pickedTheme || instruction.trim()) && !iteration.isPending;
  const changeInstruction = (text: string) => {
    setInstruction(text);
    setPickedTheme(undefined);
  };
  const request = {
    theme: chosenTheme,
    instruction: pickedTheme ? undefined : instruction.trim() || undefined,
  };
  const ideas = useChangeSuggestions({
    surface: "animate",
    query: motionIdeasQuery(item),
    onDemand: true,
    fresh: (refresh) => askMotionIdeas(item, refresh),
    enabled: (asking || manual) && offered,
    onPick: manual ? setPrompt : changeInstruction,
  });
  const write = (motion: Pick<AnimateRequest, "theme" | "instruction"> = request) => {
    writing.current?.abort();
    writing.current = new AbortController();
    writer.mutate(
      {
        ...motion,
        source,
        profileId,
        modifiers,
        signal: writing.current.signal,
      },
      { onSuccess: (written) => setPrompt(written.prompt) },
    );
  };
  useEffect(() => {
    if (!manual && (theme !== "custom" || chosen)) write();
    return () => writing.current?.abort();
  }, []);
  const written = writer.data;
  const animate = (motion: Pick<AnimateRequest, "theme" | "instruction"> = request) => {
    if ((motion.theme === "custom" && !motion.instruction) || iteration.isPending) return;
    if (review) return write(motion);
    iteration.mutate(
      {
        kind: "animate",
        ...motion,
        source,
        profileId,
        modifiers,
      },
      submitted,
    );
  };
  const submitPrompt = () => {
    if (!prompt.trim() || iteration.isPending) return;
    if (manual) {
      iteration.mutate(
        { kind: "prompt", operation: "animate", prompt: prompt.trim(), profileId },
        submitted,
      );
      return;
    }
    if (!written) return;
    iteration.mutate(
      {
        kind: "animate",
        ...request,
        source,
        modifiers,
        written: { ...written, prompt: prompt.trim() },
      },
      submitted,
    );
  };
  const title = manual ? "Motion Prompt" : asking ? "Custom Animation" : "Review Prompt";
  const hasPrompt = manual || Boolean(written);
  const submitLabel = manual ? "Animate" : "Run";
  const queueError = iteration.error && (
    <Alert color="red" title="Couldn't Queue the Video">
      {iteration.error.message}
    </Alert>
  );
  const content = (
    <>
      {asking ? (
        <form
          className={phone ? textClasses.body : undefined}
          data-text-box={phone ? "instruction" : undefined}
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            animate();
          }}
        >
          <Stack flex={phone ? 1 : undefined} mih={phone ? 0 : undefined}>
            {queueError}
            <TextBox
              aria-label="Instruction"
              placeholder={themeLabel ?? "What should happen in the video?"}
              autosize={!phone}
              minRows={3}
              data-autofocus={!phone || undefined}
              inline
              value={pickedTheme ? "" : instruction}
              onChange={changeInstruction}
              tools={
                offered || templates.length
                  ? [requestTool(templates, offered ? ideas : undefined)]
                  : []
              }
              submit={
                phone
                  ? [
                      {
                        label: review ? "Write Prompt" : "Animate",
                        disabled: !canAnimate,
                        onSubmit: () => animate(),
                      },
                    ]
                  : undefined
              }
            />
            {!phone && (
              <DialogFooter onCancel={onClose}>
                <Button type="submit" disabled={!canAnimate}>
                  {review ? "Write Prompt" : "Animate"}
                </Button>
              </DialogFooter>
            )}
          </Stack>
        </form>
      ) : writer.isPending ? (
        <LoadingState label="Writing Prompt…" />
      ) : (
        <form
          className={phone ? textClasses.body : undefined}
          data-text-box={phone ? "prompt" : undefined}
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            submitPrompt();
          }}
        >
          <Stack flex={phone ? 1 : undefined} mih={phone ? 0 : undefined}>
            {queueError}
            {writer.error && (
              <Alert color="red" title="Couldn't Write the Prompt">
                {writer.error.message}
              </Alert>
            )}
            {hasPrompt && (
              <>
                <TextBox
                  label="Prompt"
                  placeholder={manual ? "What should happen in the video?" : undefined}
                  autosize={!phone}
                  minRows={4}
                  data-autofocus={!phone || undefined}
                  inline
                  value={prompt}
                  onChange={setPrompt}
                  tools={
                    manual && offered
                      ? [
                          {
                            ...requestTool([], ideas),
                            menu: assistMenu({
                              suggestions: ideas,
                              templates: [],
                              last: [
                                {
                                  id: "write-prompt",
                                  label: "Write Prompt",
                                  icon: icons.assistant,
                                  disabled: !prompt.trim(),
                                  onClick: () =>
                                    write({ theme: "custom", instruction: prompt.trim() }),
                                },
                              ],
                            }),
                          },
                        ]
                      : []
                  }
                  submit={
                    phone
                      ? [
                          {
                            label: submitLabel,
                            disabled: !prompt.trim() || iteration.isPending,
                            onSubmit: submitPrompt,
                          },
                        ]
                      : undefined
                  }
                />
                {written && (
                  <Text size="sm" c="dimmed">
                    {written.profileLabel}
                    {written.cloud ? " · Cloud" : ""}
                  </Text>
                )}
              </>
            )}
            {(!phone || !hasPrompt) && (
              <DialogFooter onCancel={onClose}>
                {hasPrompt ? (
                  <Button type="submit" disabled={!prompt.trim() || iteration.isPending}>
                    {submitLabel}
                  </Button>
                ) : (
                  <Button onClick={() => write()}>Retry</Button>
                )}
              </DialogFooter>
            )}
          </Stack>
        </form>
      )}
    </>
  );
  return phone ? (
    <TextEntrySheet
      opened
      id={id}
      onClose={onClose}
      title={title}
      fieldTitles={{ instruction: title, prompt: title }}
    >
      {() => content}
    </TextEntrySheet>
  ) : (
    <Modal opened id={id} onClose={closeWhenTop(id, onClose)} title={title} size="md">
      {content}
    </Modal>
  );
}
