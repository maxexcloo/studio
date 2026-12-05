import { Box } from "@mantine/core";
import type { StoreMedia } from "studio-web/types";

import { icons } from "../../ui/icons";
import { TextBox } from "../../ui/TextBox";
import { SendButton } from "../generation/AskChange";
import { useAccess } from "../generation/composer/access";
import { useChatModel } from "../generation/composer/models";
import type { ItemDialogs } from "./MediaActionsDialogs";
import { useItemWrites } from "./MediaActionsWrites";

import classes from "./MediaViewer.module.css";

/**
 * The prompt over the viewer's actions: edit it and Generate runs the item again with it, with
 * the item's settings. Each item keeps its edit while the viewer steps away and back; the AI
 * tool asks for a change to the image in words.
 */
export function MediaViewerPrompt({
  item,
  draft,
  setDraft,
  dialogs,
}: {
  item: StoreMedia;
  /** The item's edited prompt, kept while the viewer is open. */
  draft?: string;
  setDraft: (prompt: string) => void;
  dialogs: ItemDialogs;
}) {
  const access = useAccess();
  const writer = useChatModel();
  const { edit, recreate } = useItemWrites();
  const prompt = draft ?? item.prompt;
  const setPrompt = setDraft;
  const running = recreate.isPending || edit.isPending;
  const disabled = !prompt.trim() || prompt.trim() === item.prompt.trim() || running;
  const generate = () =>
    recreate.mutate(
      { ids: [item.id], prompt: prompt.trim() },
      { onSuccess: () => setPrompt(item.prompt) },
    );
  const ask =
    access.assistant && writer && item.kind === "image"
      ? [
          {
            id: "assistant",
            label: "Ask for a Change…",
            icon: icons.assistant,
            onClick: () =>
              dialogs.open({
                kind: "text",
                request: {
                  title: "Ask for a Change",
                  action: "Recreate",
                  label: "Change",
                  send: (change) =>
                    edit.mutate({ change, id: item.id, mode: "recreate", model: writer }),
                },
              }),
          },
        ]
      : undefined;
  return (
    <Box className={classes.promptRow} miw={0}>
      <TextBox
        aria-label="Prompt"
        placeholder="Prompt…"
        variant="unstyled"
        autosize
        oneLine
        expandWithin="[data-viewer-actions]"
        minRows={1}
        maxRows={4}
        className={classes.prompt}
        value={prompt}
        readOnly={running}
        onChange={setPrompt}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          if (!disabled) generate();
        }}
        tools={ask}
        reset={item.prompt}
        send={<SendButton label="Generate" disabled={disabled} onClick={generate} />}
      />
    </Box>
  );
}
