import { History, Pin, Search, X } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import { clearRecent, likePrompt, useForget, usePin, useRecent } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { pickerKeys } from "../../ui/picker-keys";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { propose } from "./proposal";

/**
 * Recent prompts, or negative prompts for their own field: search, pinned first, use counts, Pin,
 * Forget, Pin Current, and Clear All with Undo. Loading a prompt replaces it with Undo.
 */
export function RecentChip(props: { field?: "negative" | "prompt" }) {
  const field = () => props.field ?? "prompt";
  const [q, setQ] = createSignal("");
  const recent = useRecent(field(), q);
  const forget = useForget(),
    pin = usePin();
  const current = () => (field() === "negative" ? draft().negative : draft().prompt);
  const use = (text: string) =>
    field() === "negative"
      ? updateDraft({ negative: text })
      : text !== draft().prompt && propose(text, "From Recent");
  return (
    <Chip
      label={field() === "negative" ? "Recent Negative Prompts" : "Recent"}
      icon={<Icon of={History} />}
      size="md"
      tall
      footer={
        <div class="flex w-full items-center justify-between gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!current().trim()}
            title="Cmd or Ctrl+S"
            onClick={() => void likePrompt(current().trim(), field())}
          >
            <Icon of={Pin} />
            Pin Current
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!(recent.data ?? []).some((p) => !p.pinned)}
            onClick={() => clearRecent(field())}
          >
            Clear All
          </Button>
        </div>
      }
    >
      {(close) => (
        <div class="space-y-2" {...pickerKeys}>
          <TextField
            label="Search Recent"
            hideLabel
            value={q()}
            onChange={setQ}
            placeholder="Search Recent Prompts"
            icon={<Icon of={Search} />}
            inputmode="search"
          />
          <Loading fallback={<LoadingState label="Loading Recent Prompts" compact />}>
            <ul class="-mx-3">
              <For
                each={recent.data ?? []}
                fallback={
                  <li>
                    <Empty compact>No recent prompts match.</Empty>
                  </li>
                }
              >
                {(p) => (
                  <li class="group flex items-center gap-1">
                    <Choice
                      onClick={() => {
                        use(p.prompt);
                        close();
                      }}
                    >
                      <span class="line-clamp-3 break-words">{p.prompt}</span>
                      <Show when={p.pinned || p.uses > 1}>
                        <span class="block text-xs text-muted tabular-nums">
                          {[p.pinned && "Pinned", p.uses > 1 && `×${p.uses}`]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </Show>
                    </Choice>
                    <Button
                      size="sm"
                      variant="ghost"
                      label={p.pinned ? "Unpin" : "Pin"}
                      onClick={() => pin.mutate(p)}
                    >
                      <Icon of={Pin} class={p.pinned ? "fill-current" : ""} />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      label="Forget"
                      onClick={() => forget.mutate(p)}
                    >
                      <Icon of={X} />
                    </Button>
                  </li>
                )}
              </For>
            </ul>
          </Loading>
        </div>
      )}
    </Chip>
  );
}
