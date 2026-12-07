import { ActionIcon, Box, Group, Paper, Tooltip } from "@mantine/core";
import { ArrowUp } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { TextBox, TextToolsBar } from "../../ui/TextBox";
import { useKeyboard, useTypingIn } from "../../ui/useKeyboard";
import { usePhone, useTouch } from "../../ui/usePhone";
import { ChipOption, ChipSelect } from "../generation/ChipSelect";
import type { ChatModel } from "./data";

import classes from "./Chat.module.css";

/**
 * The message box, its model and Send. Enter sends and Shift+Enter starts a line where there is a
 * keyboard with Enter to spare; touch keyboards keep Enter for new lines. While a phone types in
 * it, it alone rises above the keyboard.
 */
export function ChatComposer({
  draft,
  onDraft,
  model,
  models,
  onModel,
  modelLocked,
  blocked,
  focusKey,
  onSend,
}: {
  draft: string;
  onDraft: (draft: string) => void;
  model: string | undefined;
  models: ChatModel[];
  onModel: (model: string) => void;
  /** The model can't change now, such as while a reply runs. */
  modelLocked: boolean;
  /** Sending waits, such as for the model list or a running reply. */
  blocked: boolean;
  /** Desktop focuses the box again whenever this changes, such as on opening a conversation. */
  focusKey: string;
  onSend: (content: string) => void;
}) {
  const phone = usePhone();
  const touch = useTouch();
  const field = useRef<HTMLTextAreaElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [toolsBar, setToolsBar] = useState<HTMLDivElement | null>(null);
  const typing = useTypingIn(touch, (element) => Boolean(surface.current?.contains(element)));
  const keyboard = useKeyboard(typing);
  const content = draft.trim();
  const canSend = Boolean(content && model) && !blocked;
  const send = () => {
    if (canSend) onSend(content);
  };
  useEffect(() => {
    if (!touch) field.current?.focus({ preventScroll: true });
  }, [focusKey, touch]);
  const enter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || touch) return;
    event.preventDefault();
    send();
  };
  return (
    <Box
      ref={surface}
      className={classes.composer}
      style={{ "--chat-keyboard-inset": `${typing ? keyboard.inset : 0}px` } as CSSProperties}
    >
      <Paper radius="xl" shadow="xl" withBorder className={classes.composerSurface}>
        <TextToolsBar.Provider value={phone ? toolsBar : null}>
          <TextBox
            ref={field}
            aria-label="Message"
            placeholder="Message"
            variant="unstyled"
            inline
            autosize
            minRows={1}
            maxRows={8}
            maxLength={16384}
            value={draft}
            onChange={onDraft}
            onKeyDown={enter}
          />
        </TextToolsBar.Provider>
        <Group gap="xs" wrap="nowrap" justify="space-between">
          <ChipSelect
            name="Model"
            label={model ? (models.find(({ id }) => id === model)?.name ?? model) : "No Model"}
            disabled={modelLocked || models.length === 0}
            data={[false, true].flatMap((cloud) => {
              const items = models
                .filter((each) => each.cloud === cloud)
                .map(({ id, name }) => ({ value: id, label: name }));
              return items.length ? [{ group: cloud ? "Cloud" : "Local", items }] : [];
            })}
            value={model ?? null}
            renderOption={({ option, checked }) => (
              <ChipOption label={option.label} checked={checked} />
            )}
            onChange={(value) => value && onModel(value)}
          />
          <Group gap={4} wrap="nowrap" ref={setToolsBar} className={classes.composerTools} />
          <Tooltip label="Send" disabled={touch}>
            <ActionIcon
              aria-label="Send"
              size={36}
              radius="xl"
              variant="filled"
              disabled={!canSend}
              // Sending before the keyboard drops keeps the text's blur from closing first.
              onPointerDown={(event) => event.preventDefault()}
              onClick={send}
            >
              <ArrowUp size={18} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Paper>
    </Box>
  );
}
