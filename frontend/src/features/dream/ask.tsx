import { createEffect, createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";

import type { DreamCard } from "../../api/types.gen";
import { askCard } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Sheet } from "../../ui/sheet";
import { TextField } from "../../ui/text-field";

type Turn = { role: "user" | "assistant"; content: string };
const [asking, setAsking] = createSignal<{ card: DreamCard; question: string }>();
/** Opens the conversation about a card, starting with a question. */
export const openAsk = (card: DreamCard, question: string) => setAsking({ card, question });

/** Ask About This Card: Dream answers from what it knows of the card; follow-ups keep the thread. */
export function AskSheet() {
  const [pending, setPending] = createSignal(false);
  const [turns, setTurns] = createSignal<Turn[]>([]);
  const [draft, setDraft] = createSignal("");
  const send = (card: DreamCard, question: string, history: Turn[]) => {
    setTurns([...history, { role: "user", content: question }]);
    setPending(true);
    askCard(card, question, history)
      .then((r) => setTurns((t) => [...t, { role: "assistant", content: r.answer }]))
      .catch((e: Error) => {
        setTurns(history);
        toast.error(e.message);
      })
      .finally(() => setPending(false));
  };
  createEffect(asking, (a) => {
    if (a) send(a.card, a.question, []);
  });
  return (
    <Sheet
      open={!!asking()}
      onOpenChange={(o) => !o && setAsking(undefined)}
      title="Ask About This Card"
      placement="right"
      tall
      footer={
        <form
          class="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const text = draft().trim();
            if (!text || pending() || !asking()) return;
            setDraft("");
            send(asking()!.card, text, turns());
          }}
        >
          <div class="min-w-0 flex-1">
            <TextField
              label="Question"
              value={draft()}
              onChange={setDraft}
              placeholder={pending() ? "Thinking…" : "Ask about this card"}
            />
          </div>
          <Button type="submit" disabled={!draft().trim() || pending()}>
            Ask
          </Button>
        </form>
      }
    >
      <div class="space-y-3 text-sm">
        <For each={turns()}>
          {(t) => (
            <p class={t.role === "user" ? "text-muted" : "whitespace-pre-wrap"}>{t.content}</p>
          )}
        </For>
        <Show when={pending()}>
          <p class="text-muted">Thinking…</p>
        </Show>
      </div>
    </Sheet>
  );
}
