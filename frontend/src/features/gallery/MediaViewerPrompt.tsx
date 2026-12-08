import { Box } from "@mantine/core";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { TextBox } from "../../ui/TextBox";
import { useChatAbout } from "../chat/links";
import { useAccess } from "../generation/composer/access";
import { useChatModel } from "../generation/composer/models";
import type { ItemDialogs } from "./MediaActionsDialogs";
import { useItemWrites } from "./MediaActionsWrites";
import { ProposalLabel, SendButton } from "./ProposalLabel";
import { type ChangeAsk, type Proposal, useReviewFirst } from "./viewerReview";

import classes from "./MediaViewer.module.css";

/**
 * The prompt over the viewer's actions: edit it and Generate runs the item again with it, with
 * the item's settings. Each item keeps its edit while the viewer steps away and back; the AI
 * tools ask for a change to the item in words, always for review on a video, or start a chat
 * about it. A proposal under review fills the field, named below it, and Run queues it as the edit
 * or recreate it was asked for; Undo brings back the text it replaced.
 */
export function MediaViewerPrompt({
  item,
  draft,
  setDraft,
  dialogs,
  proposal,
  asking,
  propose,
  settle,
}: {
  item: StoreMedia;
  /** The item's edited prompt, kept while the viewer is open. */
  draft?: string;
  setDraft: (prompt: string) => void;
  dialogs: ItemDialogs;
  proposal?: Proposal;
  /** The assistant is writing this item's proposal. */
  asking: boolean;
  propose: (ask: ChangeAsk) => void;
  /** Drops the proposal once it has run or been undone. */
  settle: () => void;
}) {
  const access = useAccess();
  const writer = useChatModel();
  const { edit, recreate } = useItemWrites();
  const review = useReviewFirst(true);
  const prompt = draft ?? item.prompt;
  const setPrompt = setDraft;
  const running = recreate.isPending || edit.isPending;
  const disabled =
    !prompt.trim() || (!proposal && prompt.trim() === item.prompt.trim()) || running || asking;
  const generate = () => {
    const sent = prompt.trim();
    recreate.mutate(
      proposal
        ? {
            ids: [item.id],
            prompt: sent,
            model: proposal.model,
            ...(proposal.count && { count: proposal.count }),
            ...(proposal.mode === "edit" ? { reference: true } : { sameSeed: true }),
          }
        : { ids: [item.id], prompt: sent },
      {
        onSuccess: () => {
          settle();
          setPrompt(item.prompt);
        },
      },
    );
  };
  const undo: Action[] = proposal
    ? [
        {
          id: "undo",
          label: "Undo",
          icon: icons.undo,
          onClick: () => {
            settle();
            setPrompt(proposal.typed ?? item.prompt);
          },
        },
      ]
    : [];
  const send = (change: string) =>
    review.review || item.kind === "video"
      ? propose({ change, label: "Ask for a Change", mode: "recreate", model: item.model })
      : edit.mutate({ change, id: item.id, mode: "recreate", model: writer });
  const ask: Action[] =
    access.assistant && writer
      ? [
          {
            id: "assistant",
            label: "Ask for a Change…",
            icon: icons.assistant,
            disabled: asking,
            onClick: () =>
              dialogs.open({
                kind: "text",
                request: { title: "Ask for a Change", action: "Recreate", label: "Change", send },
              }),
          },
        ]
      : [];
  const chatAbout = useChatAbout();
  const chat: Action[] = chatAbout
    ? [
        {
          id: "chat-about",
          label: "Chat About This",
          icon: icons.chat,
          onClick: () => chatAbout(item),
        },
      ]
    : [];
  const label = proposal ? "Run" : "Generate";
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
        readOnly={running || asking}
        onChange={setPrompt}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          if (!disabled) generate();
        }}
        tools={[...undo, ...ask, ...chat]}
        busy={asking ? "Asking for a Change…" : undefined}
        below={
          proposal && (
            <ProposalLabel
              mode={proposal.mode}
              label={proposal.label}
              prompt={proposal.prompt}
              before={proposal.typed ?? item.prompt}
            />
          )
        }
        reset={proposal ? prompt : item.prompt}
        send={<SendButton label={label} disabled={disabled} onClick={generate} />}
      />
    </Box>
  );
}
