import { Button, Paper, Stack, Text, Textarea } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import type { DreamCard } from "./cards";

type Turn = { content: string; role: "assistant" | "user" };

/**
 * Questions about a card, answered by Studio's chat model with the conversation so far. It opens
 * on the question asked from the AI menu; a failed question leaves the conversation, so it is
 * never sent back as history without an answer.
 */
export function DreamAsk({
  card,
  question,
  onClose,
}: {
  card: DreamCard;
  question: string;
  onClose: () => void;
}) {
  const id = useId();
  const [turns, setTurns] = useState<Turn[]>(() => [{ content: question, role: "user" }]);
  const [draft, setDraft] = useState("");
  const ask = useMutation({
    mutationFn: ({ history, text }: { history: Turn[]; text: string }) =>
      api.request("POST /api/plugins/dream/cards/{id}/ask", {
        body: { history, question: text },
        params: { id: String(card.id) },
      }),
    onError: (_error, { history }) => setTurns(history),
    onSuccess: ({ answer }) =>
      setTurns((current) => [...current, { content: answer, role: "assistant" }]),
  });
  const start = useEffectEvent(() => ask.mutate({ history: [], text: question }));
  useEffect(() => start(), []);
  const send = () => {
    const text = draft.trim();
    if (!text || ask.isPending) return;
    setTurns([...turns, { content: text, role: "user" }]);
    setDraft("");
    ask.mutate({ history: turns, text });
  };
  return (
    <PhoneModal id={id} opened title="Ask About This Card" onClose={closeWhenTop(id, onClose)}>
      <Stack gap="sm">
        {turns.map((turn, index) => (
          <Paper
            key={index}
            p="sm"
            withBorder={turn.role === "assistant"}
            bg={turn.role === "user" ? "var(--mantine-color-default-hover)" : undefined}
          >
            <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
              {turn.content}
            </Text>
          </Paper>
        ))}
        <Textarea
          aria-label="Question"
          placeholder={ask.isPending ? "Thinking…" : "Ask about this card"}
          autosize
          minRows={2}
          value={draft}
          disabled={ask.isPending}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
      </Stack>
      <DialogFooter>
        <Button variant="default" onClick={onClose}>
          Close
        </Button>
        <Button disabled={!draft.trim() || ask.isPending} onClick={send}>
          Ask
        </Button>
      </DialogFooter>
    </PhoneModal>
  );
}
