import { createMemo, createSignal, For, Show } from "solid-js";

import { sendMessage } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Markdown } from "../../ui/markdown";

/**
 * A question the assistant asked, with its choices to press under it while it waits for the
 * answer; pressing one sends it as the person's message, which the thread then shows.
 */
export function Ask(props: { arguments?: string; conversation: string; answerable: boolean }) {
  const asked = createMemo(() => {
    try {
      const value = JSON.parse(props.arguments ?? "") as { question?: unknown; choices?: unknown };
      return {
        question: typeof value.question === "string" ? value.question : "",
        choices: Array.isArray(value.choices)
          ? value.choices.filter((c): c is string => typeof c === "string")
          : [],
      };
    } catch {
      return { question: "", choices: [] };
    }
  });
  const [sending, setSending] = createSignal(false);
  const answer = (choice: string) => {
    setSending(true);
    sendMessage(props.conversation, { content: choice }).catch(() => setSending(false));
  };
  return (
    <div class="space-y-2">
      <Show when={asked().question}>{(question) => <Markdown text={question()} />}</Show>
      <Show when={props.answerable && asked().choices.length}>
        <div class="flex flex-wrap gap-1.5">
          <For each={asked().choices} keyed={false}>
            {(choice) => (
              <Button
                size="sm"
                variant="secondary"
                class="rounded-full!"
                disabled={sending()}
                onClick={() => answer(choice())}
              >
                {choice()}
              </Button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
